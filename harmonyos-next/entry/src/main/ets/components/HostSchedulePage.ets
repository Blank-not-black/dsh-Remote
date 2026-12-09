import { LengthMetrics } from '@kit.ArkUI';
import { Gateway, GatewayError } from '../services/Gateway';
import { ScheduleChoice, ScheduleDelivery, ScheduleEdit, ScheduleOutcome, SchedulePatch, ScheduleReference,
  ScheduleTask, deliveryStatus, scheduleDraft, scheduleRules, scheduleStatus, scheduleTargets } from '../services/HostSchedule';
import { ScheduleEditor } from './ScheduleEditor';
import { FONT, PALETTE_KEY, SPACE, palette } from '../services/Appearance';
import { UiChip, UiGroupHead, UiIconButton, UiPageHead, UiPrimaryButton } from './UiKit';

const PAGE_SIZE: number = 15;
type ScheduleAction = 'run' | 'toggle' | 'delete';

interface Confirmation {
  action: ScheduleAction;
  task: ScheduleTask;
}

interface DeliveryRow {
  record: ScheduleDelivery;
  state: string;
}

@Component
export struct HostSchedulePage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  gateway?: Gateway;
  @Prop sessions: ScheduleChoice[] = [];
  @Prop workspaces: ScheduleChoice[] = [];
  @Prop reference?: ScheduleReference = undefined;
  @Prop checkpointReady: boolean = false;
  @Prop @Watch('back') backSignal: number = 0;
  @Prop @Watch('hostChanged') hostSignal: number = 0;
  onExit: () => void = () => {};
  onCheckpoint: (gateway: Gateway, reference?: ScheduleReference) => Promise<void> = async () => {};
  onOpenSession: (id: string) => void = () => {};
  @State private tasks: ScheduleTask[] = [];
  @State private pageOffset: number = 0;
  @State private total: number = 0;
  @State private writable?: boolean = undefined;
  @State private loaded: boolean = false;
  @State private loading: boolean = false;
  @State private busy: boolean = false;
  @State private error: string = '';
  @State private feedback: string = '';
  @State private allowRelease: boolean = false;
  @State private editing: boolean = false;
  @State private editorTask?: ScheduleTask = undefined;
  @State private detailsTask?: ScheduleTask = undefined;
  @State private confirmation?: Confirmation = undefined;
  @State private historyTask?: ScheduleTask = undefined;
  @State private deliveries: DeliveryRow[] = [];
  @State private earlier: string = '';
  @State private historyPartial: boolean = false;
  @State private historyBusy: boolean = false;
  @State private historyError: string = '';
  private mounted: boolean = false;
  private historyRevision: number = 0;

  aboutToAppear(): void {
    this.mounted = true;
    void this.refresh(true);
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.historyRevision++;
  }

  private valid(gateway: Gateway): boolean {
    return this.mounted && this.gateway === gateway;
  }

  private canWrite(): boolean {
    return this.checkpointReady && this.loaded && this.writable === true && !this.loading && !this.busy && !this.reference;
  }

  private explain(error: Object): string {
    const gateway = error instanceof GatewayError ? error : undefined;
    switch (gateway?.code) {
      case 'schedule/unsupported': return '此主机未启用或不支持自动化。';
      case 'schedule_conflict': return '任务已被其他端修改。请返回列表，重新打开任务。';
      case 'schedule_not_found': return '任务已从主机移除。';
      case 'delivery_cursor_not_found': return '历史已变化，请刷新投递记录。';
      case 'schedule_ended': return '此任务已结束。';
      case 'schedule_execution_pending': return '已有投递在等待或执行，或尚未达到主机允许的投递间隔。';
      case 'schedule/input-invalid': return '主机未接受任务设置。请核对时间、时区、规则和目标。';
      case 'schedule/target-archived': return '目标会话已归档。';
      case 'host-state/access-denied': return '此设备无权修改主机自动化。';
    }
    if (gateway?.status === 403) return '此设备无权执行该操作。';
    return error instanceof Error && error.message ? error.message : '暂时无法读取主机自动化。';
  }

  private back(): void {
    if (this.busy) return;
    if (this.confirmation) {
      this.confirmation = undefined;
    } else if (this.editing) {
      this.editing = false;
    } else if (this.historyTask) {
      this.historyRevision++;
      this.historyTask = undefined;
      this.historyBusy = false;
    } else if (this.detailsTask) {
      this.detailsTask = undefined;
    } else {
      this.onExit();
    }
  }

  private hostChanged(): void {
    if (!this.busy) void this.refresh(false);
  }

  private async loadList(offset: number): Promise<boolean> {
    const gateway = this.gateway;
    if (!gateway || this.loading) return false;
    this.loading = true;
    this.error = '';
    try {
      const reads = await Promise.all([gateway.schedulePage(offset, PAGE_SIZE), gateway.hostStateWritable()]);
      let page = reads[0];
      if (!this.valid(gateway)) return false;
      if (offset > 0 && page.items.length === 0 && offset >= page.total) {
        offset = Math.max(0, Math.floor((page.total - 1) / PAGE_SIZE) * PAGE_SIZE);
        page = await gateway.schedulePage(offset, PAGE_SIZE);
      }
      if (!this.valid(gateway)) return false;
      this.pageOffset = offset;
      this.tasks = page.items;
      this.total = page.total;
      this.writable = reads[1];
      this.loaded = true;
      return true;
    } catch (error) {
      if (this.valid(gateway)) {
        this.error = this.explain(error as Error);
        this.loaded = false;
        this.writable = undefined;
      }
      return false;
    } finally {
      if (this.valid(gateway)) this.loading = false;
    }
  }

  private outcomeText(reference: ScheduleReference): string {
    return reference.method === 'schedule.run' ? '主机已确认投递，执行状态可在投递历史中查看。' : '主机已确认更改。';
  }

  private async refresh(checkReceipt: boolean): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || this.busy || this.loading) return;
    const reference = checkReceipt ? this.reference : undefined;
    if (reference) {
      this.busy = true;
      this.allowRelease = false;
      try {
        let outcome: ScheduleOutcome = { phase: 'unknown' };
        try {
          outcome = await gateway.scheduleReceipt(reference);
        } catch {
          // A missing receipt can still be reviewed from the latest Host state.
        }
        if (!this.valid(gateway)) return;
        if (outcome.phase === 'confirmed' || outcome.phase === 'rejected') {
          await this.onCheckpoint(gateway);
          this.feedback = outcome.phase === 'confirmed' ? this.outcomeText(reference) :
            this.explain(new GatewayError('主机拒绝了自动化操作。', true, 0, outcome.code));
        } else {
          this.feedback = outcome.phase === 'running' ? '主机仍在处理，请稍后核对。' : '暂时无法确认结果，请核对当前任务和投递历史。';
        }
        const loaded = await this.loadList(this.pageOffset);
        if (this.valid(gateway) && outcome.phase === 'unknown') this.allowRelease = loaded;
      } catch (error) {
        if (this.valid(gateway)) this.feedback = this.explain(error as Error);
      } finally {
        if (this.valid(gateway)) this.busy = false;
      }
    } else {
      await this.loadList(this.pageOffset);
    }
    if (!this.valid(gateway)) return;
    if (this.historyTask && !this.historyBusy) {
      await this.readHistory(this.historyTask, true);
    } else if (this.detailsTask && !this.editing && !this.confirmation) {
      await this.openDetails(this.detailsTask.id);
    }
  }

  private async release(): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || !this.allowRelease || this.busy || !this.reference || !this.loaded || this.loading) return;
    this.busy = true;
    try {
      await this.onCheckpoint(gateway);
      if (!this.valid(gateway)) return;
      this.allowRelease = false;
      this.feedback = '已核对主机当前状态。';
    } catch (error) {
      if (this.valid(gateway)) this.feedback = this.explain(error as Error);
    } finally {
      if (this.valid(gateway)) this.busy = false;
    }
  }

  private async openEditor(task?: ScheduleTask): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || !this.canWrite()) return;
    this.feedback = '';
    this.busy = true;
    try {
      const latest = task ? await gateway.scheduleTask(task.id) : undefined;
      if (!this.valid(gateway)) return;
      this.editorTask = latest;
      this.editing = true;
    } catch (error) {
      if (this.valid(gateway)) this.feedback = this.explain(error as Error);
    } finally {
      if (this.valid(gateway)) this.busy = false;
    }
  }

  private async openDetails(id: string): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || this.busy) return;
    this.busy = true;
    try {
      const task = await gateway.scheduleTask(id);
      if (this.valid(gateway)) this.detailsTask = task;
    } catch (error) {
      if (this.valid(gateway)) this.feedback = this.explain(error as Error);
    } finally {
      if (this.valid(gateway)) this.busy = false;
    }
  }

  private saveEditor(patch: SchedulePatch): void {
    const task = this.editorTask;
    const target = patch.target;
    if (target?.kind === 'session' && !this.sessions.some(choice => choice.value === target.sessionId)) {
      this.feedback = '请选择当前未归档的会话。';
      return;
    }
    if (task) {
      const edit: ScheduleEdit = { id: task.id, action: 'update', expectedUpdatedAt: task.updatedAt ?? null, patch: patch };
      void this.write({ method: 'schedule.edit', taskId: task.id }, edit, task);
    } else {
      void this.write({ method: 'schedule.create' }, patch);
    }
  }

  private action(task: ScheduleTask, action: ScheduleAction): void {
    if (!this.canWrite()) return;
    if (action === 'toggle') {
      const edit: ScheduleEdit = { id: task.id, action: 'update', expectedUpdatedAt: task.updatedAt ?? null,
        patch: { active: task.status === 'paused' } };
      void this.write({ method: 'schedule.edit', taskId: task.id }, edit, task);
    } else {
      this.confirmation = { action: action, task: task };
    }
  }

  private confirmAction(): void {
    const confirmation = this.confirmation;
    if (!confirmation || !this.canWrite()) return;
    const task = confirmation.task;
    this.confirmation = undefined;
    if (confirmation.action === 'delete') {
      const edit: ScheduleEdit = { id: task.id, action: 'delete', expectedUpdatedAt: task.updatedAt ?? null };
      void this.write({ method: 'schedule.edit', taskId: task.id, deleting: true }, edit, task);
    } else {
      void this.write({ method: 'schedule.run', taskId: task.id }, undefined, task);
    }
  }

  private async write(reference: ScheduleReference, settings?: SchedulePatch | ScheduleEdit, task?: ScheduleTask): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || !this.canWrite()) return;
    this.busy = true;
    this.feedback = '';
    this.allowRelease = false;
    let submitted = false;
    try {
      if (await gateway.hostStateWritable() !== true) {
        this.writable = false;
        throw new GatewayError('无法确认此设备可修改主机自动化。', true);
      }
      if (task) {
        const latest = await gateway.scheduleTask(task.id);
        if ((latest.updatedAt ?? null) !== (task.updatedAt ?? null)) {
          throw new GatewayError('', true, 0, 'schedule_conflict');
        }
        if (reference.method === 'schedule.run' && latest.executionActive === true) {
          throw new GatewayError('', true, 0, 'schedule_execution_pending');
        }
      }
      if (!this.valid(gateway)) return;
      await gateway.mutateSchedule(reference, settings, async id => {
        if (!this.valid(gateway)) throw new GatewayError('当前主机连接已变化。', true);
        await this.onCheckpoint(gateway, { method: reference.method, taskId: reference.taskId, deleting: reference.deleting,
          receiptId: id });
        submitted = true;
      });
      if (!this.valid(gateway)) return;
      this.editing = false;
      if (reference.deleting) this.detailsTask = undefined;
      this.feedback = this.outcomeText(reference);
      await this.onCheckpoint(gateway);
    } catch (error) {
      if (!this.valid(gateway)) return;
      try {
        if (submitted && error instanceof GatewayError && error.rejected) await this.onCheckpoint(gateway);
        this.feedback = !submitted || (error instanceof GatewayError && error.rejected) ?
          this.explain(error as Error) : '暂时无法确认结果，请刷新核对。';
        if (submitted && !(error instanceof GatewayError && error.rejected)) this.editing = false;
      } catch (checkpointError) {
        this.feedback = this.explain(checkpointError as Error);
      }
    } finally {
      if (this.valid(gateway)) {
        await this.loadList(reference.method === 'schedule.create' && !this.editing ? 0 : this.pageOffset);
        if (this.valid(gateway)) {
          this.busy = false;
          if (this.detailsTask && !this.editing) await this.openDetails(this.detailsTask.id);
        }
      }
    }
  }

  private async readHistory(task: ScheduleTask, reset: boolean): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || this.historyBusy) return;
    if (reset) {
      this.historyRevision++;
      this.historyTask = task;
      this.deliveries = [];
      this.earlier = '';
      this.historyPartial = false;
    }
    const revision = this.historyRevision;
    this.historyBusy = true;
    this.historyError = '';
    try {
      const page = await gateway.scheduleHistory(task.id, reset ? undefined : this.earlier);
      if (!this.valid(gateway) || revision !== this.historyRevision) return;
      const known = new Set(this.deliveries.map(row => row.record.messageId));
      const next: DeliveryRow[] = [];
      for (const record of page.records) {
        if (known.has(record.messageId)) continue;
        known.add(record.messageId);
        next.push({ record: record, state: 'unverified' });
      }
      this.deliveries = this.deliveries.concat(next);
      this.earlier = page.nextBefore ?? '';
      this.historyPartial = this.historyPartial || page.earlierRecordsUnavailable === true || page.earlierRecordsPruned === true;
      if (reset && next.length) void this.checkDelivery(next[0]);
    } catch (error) {
      if (this.valid(gateway) && revision === this.historyRevision) this.historyError = this.explain(error as Error);
    } finally {
      if (this.valid(gateway) && revision === this.historyRevision) this.historyBusy = false;
    }
  }

  private deliveryState(id: string, state: string): void {
    this.deliveries = this.deliveries.map((row): DeliveryRow =>
      row.record.messageId === id ? { record: row.record, state: state } : row);
  }

  private async checkDelivery(row: DeliveryRow): Promise<void> {
    const gateway = this.gateway;
    const record = row.record;
    if (!gateway || !record.targetSessionId || row.state === 'checking') return;
    const revision = this.historyRevision;
    this.deliveryState(record.messageId, 'checking');
    let state = 'unverified';
    try {
      state = await gateway.scheduleDeliveryStatus(record.targetSessionId, record.messageId);
    } catch {
      // A saved delivery may outlive the associated session or turn history.
    }
    if (this.valid(gateway) && revision === this.historyRevision) this.deliveryState(record.messageId, state);
  }

  private time(value?: string): string {
    return value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : '—';
  }

  private target(task: ScheduleTask): string {
    const target = task.target;
    const kind = scheduleTargets.find(choice => choice.value === target?.kind)?.label ?? '主机目标';
    if (target?.kind === 'session') {
      return kind + ' · ' + (this.sessions.find(row => row.value === target.sessionId)?.label ?? target.sessionId ?? '—');
    }
    return kind + ' · ' + (target?.create?.cwd || '主机默认工作区');
  }

  private rule(task: ScheduleTask): string {
    const value = scheduleDraft('', task).time;
    if (!value) return '—';
    return task.kind === 'after' || task.kind === 'every' ? value + ' 秒' : value;
  }

  // 行内危险 chip（删除）：errorSoft 底 + errorLine 描边 + error 字，32 高、圆角 9；不做红色实心块。
  // 1px 描边必须画在外层容器：内层 Button 同时设 border + borderRadius 时，外层 clip(true) 会在
  // 四个圆角处把描边裁成断框（docs/harmonyos-ui-parity.md §4.5）。
  @Builder
  private dangerChip(label: string, controlId: string, enabled: () => boolean, action: () => void) {
    Column() {
      Button(label)
        .type(ButtonType.Normal)
        .height('100%')
        .padding({ left: SPACE.md, right: SPACE.md })
        .backgroundColor(Color.Transparent)
        .fontSize(FONT.button)
        .fontWeight(FontWeight.Medium)
        .fontColor(palette(this.paletteId).error)
        .enabled(enabled())
        .id(controlId)
        .onClick(action)
    }
    .height(32)
    .backgroundColor(palette(this.paletteId).errorSoft)
    .border({ width: 1, color: palette(this.paletteId).errorLine })
    .borderRadius(9)
    .clip(true)
    .opacity(enabled() ? 1 : 0.45)
  }

  // 面板里的危险主操作（确认删除）：与 UiPrimaryButton 同尺寸，但用 errorSoft/errorLine/error 语义色。
  @Builder
  private dangerPrimary(label: string, controlId: string, enabled: () => boolean, action: () => void) {
    Column() {
      Button(label)
        .type(ButtonType.Normal)
        .width('100%')
        .height('100%')
        .padding({ left: SPACE.lg, right: SPACE.lg })
        .backgroundColor(Color.Transparent)
        .fontSize(FONT.title)
        .fontWeight(600)
        .fontColor(palette(this.paletteId).error)
        .enabled(enabled())
        .id(controlId)
        .onClick(action)
    }
    .layoutWeight(1)
    .height(44)
    .backgroundColor(palette(this.paletteId).errorSoft)
    .border({ width: 1, color: palette(this.paletteId).errorLine })
    .borderRadius(12)
    .clip(true)
    .opacity(enabled() ? 1 : 0.45)
  }

  @Builder
  private taskRow(task: ScheduleTask, index: number) {
    Column({ space: 8 }) {
      Text(task.title).fontSize(15).fontWeight(600).fontColor(palette(this.paletteId).ink)
      Text(scheduleStatus(task.status) + ' · ' + (scheduleRules.find(row => row.value === task.kind)?.label ?? task.kind ?? ''))
        .fontSize(FONT.body).fontColor(palette(this.paletteId).muted)
      if (task.status === 'active' && task.scheduledAt) {
        Text('下次触发 ' + this.time(task.scheduledAt) + '（本机时间）').fontSize(FONT.meta)
          .fontColor(palette(this.paletteId).muted)
      }
      Text(this.target(task)).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      if (task.prompt) {
        Text(task.prompt).fontSize(FONT.body).fontColor(palette(this.paletteId).ink).maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      Flex({ wrap: FlexWrap.Wrap,
        space: { main: LengthMetrics.vp(SPACE.sm), cross: LengthMetrics.vp(SPACE.sm) } }) {
        UiChip({ label: '详情', viewId: 'schedule_detail_' + task.id, isEnabled: !this.busy,
          onTap: () => { void this.openDetails(task.id); } }).id('schedule_detail_' + task.id)
        UiChip({ label: '投递历史', viewId: 'schedule_history_' + task.id, isEnabled: !this.busy,
          onTap: () => { void this.readHistory(task, true); } }).id('schedule_history_' + task.id)
        UiChip({ label: '编辑', viewId: 'edit_schedule_' + task.id, isEnabled: this.canWrite(),
          onTap: () => { void this.openEditor(task); } }).id('edit_schedule_' + task.id)
        // 立即运行是这一行里唯一的强调动作：实心 accent 主按钮（44 高、圆角 12、onAccent 字）。
        UiPrimaryButton({ label: '立即运行', viewId: 'run_schedule_' + task.id,
          isEnabled: this.canWrite() && task.executionActive !== true,
          onTap: () => this.action(task, 'run') }).id('run_schedule_' + task.id)
        if (task.status === 'active' || task.status === 'paused') {
          UiChip({ label: task.status === 'active' ? '暂停' : '恢复', viewId: 'toggle_schedule_' + task.id,
            isEnabled: this.canWrite(), onTap: () => this.action(task, 'toggle') }).id('toggle_schedule_' + task.id)
        }
        this.dangerChip('删除', 'delete_schedule_' + task.id, () => this.canWrite(),
          () => this.action(task, 'delete'))
      }.width('100%')
    }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 })
      .constraintSize({ minHeight: 56 })
      .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
      .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private details(task: ScheduleTask) {
    Scroll() {
      Column({ space: SPACE.md }) {
        Text(task.title).fontSize(FONT.title).fontWeight(600).fontColor(palette(this.paletteId).ink)
        Text(scheduleStatus(task.status) + ' · ' + (scheduleRules.find(row => row.value === task.kind)?.label ?? task.kind ?? ''))
          .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
        Text(this.rule(task)).id('schedule_detail_rule').fontSize(FONT.body).fontColor(palette(this.paletteId).ink)
        if (task.weekdays?.length) {
          Text('星期 ' + task.weekdays?.join('、')).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
        }
        if (task.timeZone) {
          Text(task.timeZone).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
        }
        if (task.status === 'active' && task.scheduledAt) {
          Text('下次触发 ' + this.time(task.scheduledAt) + '（本机时间）').fontSize(FONT.meta)
            .fontColor(palette(this.paletteId).muted)
        }
        Text(this.target(task)).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
        Text('任务内容').fontSize(FONT.title).fontWeight(600).fontColor(palette(this.paletteId).ink)
        Text(task.prompt ?? '').id('schedule_detail_prompt').fontSize(FONT.title).fontColor(palette(this.paletteId).ink)
          .copyOption(CopyOptions.LocalDevice)
        Row({ space: SPACE.sm }) {
          UiChip({ label: '投递历史', viewId: 'schedule_detail_history', isEnabled: !this.busy,
            onTap: () => { void this.readHistory(task, true); } }).id('schedule_detail_history')
          UiChip({ label: '编辑', viewId: 'schedule_detail_edit', isEnabled: this.canWrite(),
            onTap: () => { void this.openEditor(task); } }).id('schedule_detail_edit')
        }.width('100%')
      }.width('100%').padding(SPACE.xl).alignItems(HorizontalAlign.Start)
        .backgroundColor(palette(this.paletteId).surface)
        .borderRadius(18)
        .border({ width: 1, color: palette(this.paletteId).line })
    }.width('100%').layoutWeight(1).align(Alignment.Top)
  }

  @Builder
  private catalog() {
    if (!this.tasks.length && this.loaded) {
      Text('主机暂无自动化任务。').fontSize(15).fontColor(palette(this.paletteId).muted)
    }
    if (this.tasks.length) {
      UiGroupHead({ title: '自动化任务', viewId: 'schedule_list_head' })
    }
    // 卡片按内容高度撑开（任务少时不留大片空白），内容超过剩余高度时在卡片内滚动。
    // 圆角/描边/裁切放在内容容器上：外层 Scroll 只当滚动视口，若把视觉放在 Scroll 上、
    // 再给它 layoutWeight(1)，卡片会被撑到整页高（模拟器验收发现）。
    Scroll() {
      Column() {
        ForEach(this.tasks, (task: ScheduleTask, index: number) => {
          this.taskRow(task, index)
        }, (task: ScheduleTask) => task.id + ':' + (task.updatedAt ?? '') + ':' + task.status + ':' +
          task.scheduledAt + ':' + task.executionActive)
      }
      .width('100%')
      .borderRadius(16)
      .backgroundColor(palette(this.paletteId).surface)
      .border({ width: 1, color: palette(this.paletteId).line })
      .clip(true)
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    if (this.total > PAGE_SIZE) {
      Row({ space: SPACE.sm }) {
        UiChip({ label: '上一页', viewId: 'schedule_prev',
          isEnabled: !this.loading && !this.busy && this.pageOffset > 0,
          onTap: () => { void this.loadList(this.pageOffset - PAGE_SIZE); } }).id('schedule_prev')
        Text(String(this.pageOffset / PAGE_SIZE + 1) + ' / ' + Math.ceil(this.total / PAGE_SIZE))
          .fontSize(FONT.body).fontColor(palette(this.paletteId).muted)
        UiChip({ label: '下一页', viewId: 'schedule_next',
          isEnabled: !this.loading && !this.busy && this.pageOffset + PAGE_SIZE < this.total,
          onTap: () => { void this.loadList(this.pageOffset + PAGE_SIZE); } }).id('schedule_next')
      }.width('100%').alignItems(VerticalAlign.Center)
    }
  }

  @Builder
  private history() {
    Text(this.historyTask?.title ?? '').fontSize(FONT.title).fontWeight(600).fontColor(palette(this.paletteId).ink)
    Text('投递表示消息已写入会话收件箱。').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
    if (this.historyError || this.historyPartial) {
      Text(this.historyError || '更早的记录已清理或不可用。').fontSize(FONT.meta)
        .fontColor(palette(this.paletteId).muted)
    }
    if (this.historyBusy) {
      Text('正在读取投递记录…').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
    } else if (this.deliveries.length === 0 && !this.historyError) {
      Text('暂无已保存的投递记录。').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
    }
    // 与任务列表同一条规则：卡片按内容高度撑开，外层 Scroll 只当滚动视口。
    if (this.deliveries.length) {
      Scroll() {
        Column() {
          ForEach(this.deliveries, (row: DeliveryRow, index: number) => {
            Column({ space: SPACE.sm }) {
              Text(deliveryStatus(row.state)).id('schedule_execution_' + row.record.messageId)
                .fontSize(FONT.title).fontWeight(600).fontColor(palette(this.paletteId).ink)
              Text('计划 ' + this.time(row.record.scheduledAt) + '\n投递 ' + this.time(row.record.deliveredAt))
                .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
              if (typeof row.record.prompt === 'string') {
                Text(row.record.prompt).fontSize(FONT.body).fontColor(palette(this.paletteId).ink)
                  .copyOption(CopyOptions.LocalDevice)
              }
              Row({ space: SPACE.sm }) {
                UiChip({ label: '核对执行', viewId: 'check_delivery_' + row.record.messageId,
                  isEnabled: !!row.record.targetSessionId && row.state !== 'checking',
                  onTap: () => { void this.checkDelivery(row); } })
                  .id('check_delivery_' + row.record.messageId)
                UiChip({ label: '打开会话', viewId: 'open_delivery_' + row.record.messageId,
                  isEnabled: !!row.record.targetSessionId && !this.busy,
                  onTap: () => this.onOpenSession(row.record.targetSessionId ?? '') })
                  .id('open_delivery_' + row.record.messageId)
              }.width('100%')
            }.width('100%').alignItems(HorizontalAlign.Start)
              .padding({ left: 14, right: 14, top: 12, bottom: 12 })
              .constraintSize({ minHeight: 56 })
              .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
          }, (row: DeliveryRow) => row.record.messageId + ':' + row.state)
        }
        .width('100%')
        .borderRadius(16)
        .backgroundColor(palette(this.paletteId).surface)
        .border({ width: 1, color: palette(this.paletteId).line })
        .clip(true)
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
    }
    if (this.earlier) {
      Row() {
        UiChip({ label: '加载更早记录', viewId: 'schedule_history_more', isEnabled: !this.historyBusy,
          onTap: () => { if (this.historyTask) void this.readHistory(this.historyTask, false); } })
          .id('schedule_history_more')
      }.width('100%')
    }
  }

  // 确认面板：bg2 底 + 1px line + 圆角 18，标题 15/600、说明 12 muted；
  // 底部一行是主操作（投递 accent 实心 / 删除 errorSoft）吃满剩余宽度 + 取消 chip。
  @Builder
  private confirm() {
    Column({ space: SPACE.md }) {
      Text(this.confirmation?.task.title ?? '').fontSize(FONT.title).fontWeight(600)
        .fontColor(palette(this.paletteId).ink).width('100%')
      Text(this.confirmation?.action === 'delete' ? '删除任务及其保存的投递记录。已投递的会话消息会保留。' :
        '请求主机立即向任务目标投递一次。').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
        .width('100%')
      Row({ space: SPACE.sm }) {
        if (this.confirmation?.action === 'delete') {
          this.dangerPrimary('确认删除', 'confirm_schedule_action', () => this.canWrite(),
            () => this.confirmAction())
        } else {
          UiPrimaryButton({ label: '确认投递', viewId: 'confirm_schedule_action',
            isEnabled: this.canWrite(), onTap: () => this.confirmAction() })
            .layoutWeight(1).id('confirm_schedule_action')
        }
        UiChip({ label: '取消', viewId: 'cancel_schedule_action',
          onTap: () => this.confirmation = undefined }).id('cancel_schedule_action')
      }.width('100%').alignItems(VerticalAlign.Center)
    }
    .width('100%').alignItems(HorizontalAlign.Start).padding(SPACE.xl)
    .backgroundColor(palette(this.paletteId).bg2)
    .border({ width: 1, color: palette(this.paletteId).line })
    .borderRadius(18)
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 10 }) {
        UiIconButton({ label: '←', viewId: 'schedule_back_icon', isEnabled: !this.busy,
          onTap: () => this.back() }).id('schedule_back')
        Column() {
          UiPageHead({ title: this.historyTask ? '投递历史' : this.editing ? this.editorTask ? '编辑任务' : '新建任务' :
            this.detailsTask ? '任务详情' : '自动化', subtitle: '定时投递、触发时间与执行记录',
            viewId: 'schedule' }) {
            UiChip({ label: this.loading || this.busy ? '正在核对…' : '刷新', viewId: 'schedule_refresh',
              isEnabled: !this.loading && !this.busy && !this.historyBusy,
              onTap: () => { void this.refresh(true); } }).id('refresh_schedule')
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').alignItems(VerticalAlign.Center)
      if (this.error || this.feedback) {
        Text(this.error || this.feedback).id('schedule_feedback').fontSize(14).fontColor(palette(this.paletteId).ink)
      }
      if (this.reference) {
        Text('有一次提交待核对。').id('schedule_pending').fontSize(14).fontColor(palette(this.paletteId).muted)
        if (this.allowRelease) {
          Row() {
            UiChip({ label: '已核对主机状态', viewId: 'release_schedule',
              isEnabled: !this.loading && !this.busy, onTap: () => { void this.release(); } })
              .id('release_schedule')
          }.width('100%')
        }
      } else if (this.loaded && (!this.checkpointReady || this.writable !== true)) {
        Text(!this.checkpointReady ? '设备暂时无法保存操作回执，仅可查看。' :
          this.writable === false ? '此设备仅可查看自动化。' : '暂时无法确认设备写入权限。')
          .id('schedule_read_only').fontSize(14).fontColor(palette(this.paletteId).muted)
      }
      if (this.confirmation) {
        this.confirm()
      } else if (this.editing) {
        Scroll() {
          ScheduleEditor({ task: this.editorTask, sessions: this.sessions, workspaces: this.workspaces,
            locked: !this.canWrite(), onCancel: () => this.editing = false, onSave: (patch: SchedulePatch) => this.saveEditor(patch) })
        }.width('100%').layoutWeight(1).align(Alignment.Top)
      } else if (this.historyTask) {
        this.history()
      } else if (this.detailsTask) {
        this.details(this.detailsTask)
      } else {
        Text('由 DSH 主机调度。关闭应用后，运行中的主机会继续调度。').fontSize(14).fontColor(palette(this.paletteId).muted)
        UiPrimaryButton({ label: '新建任务', viewId: 'create_schedule', isEnabled: this.canWrite(),
          onTap: () => { void this.openEditor(); } }).width('100%').id('create_schedule')
        this.catalog()
      }
    }.id('host_schedule').width('100%').height('100%').constraintSize({ maxWidth: 760 })
      .padding(18).alignItems(HorizontalAlign.Start)
  }
}
