import { LengthMetrics } from '@kit.ArkUI';
import { Gateway, GatewayError } from '../services/Gateway';
import { MAX_SUBAGENT_DEPTH, SubagentCatalog, SubagentEntry, SubagentPathEntry, SubagentStop,
  subagentCanStop, subagentStopped } from '../services/Subagents';
import { CONTROL_HEIGHT, FONT, PALETTE_KEY, SPACE, palette } from '../services/Appearance';
import { UiChip, UiGroupHead, UiIconButton, UiPageHead, UiPrimaryButton } from './UiKit';

function statusLabel(entry: SubagentEntry): string {
  if (entry.completed) return '已完成';
  if (entry.activity === 'running') return '运行中';
  if (entry.activity === 'waiting') return '等待中';
  if (entry.activity === 'inactive') return '未运行';
  return '状态未知';
}

function issueLabel(issue?: string): string {
  switch (issue) {
    case 'migration-required': return '请先在 DSH 打开原会话完成迁移。';
    case 'cycle': return '该目录关系有重复或循环。';
    case 'external': return '外部代理任务可在 DSH 中查看。';
    case 'unsupported': return '当前客户端无法识别此任务类型。';
    case 'corrupt': return '主机返回的任务信息不一致。';
    default: return '暂时无法读取此任务。';
  }
}

@Component
export struct SubagentsPage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  gateway?: Gateway;
  root: SubagentPathEntry = { id: '', title: '' };
  @Prop parentIds: string[] = [];
  @Prop readOnly: boolean = false;
  @Prop archivedIds: string[] = [];
  @Prop stops: SubagentStop[] = [];
  @Prop @Watch('eventsChanged') updates: string[] = [];
  @Prop @Watch('back') backSignal: number = 0;
  onExit: () => void = () => {};
  onOpen: (entry: SubagentEntry, path: SubagentPathEntry[]) => void = () => {};
  onStop: (gateway: Gateway, parentId: string, childId: string, state?: SubagentStop) => void = () => {};
  @State private path: SubagentPathEntry[] = [];
  @State private catalog?: SubagentCatalog = undefined;
  @State private loading: boolean = false;
  @State private stopping: boolean = false;
  @State private feedback: string = '';
  @State private confirmation?: SubagentEntry = undefined;
  @State private checked: string[] = [];
  private readId: number = 0;
  private refreshTimer: number = -1;
  private disposed: boolean = false;

  aboutToAppear(): void {
    this.disposed = false;
    this.navigate([this.root]);
  }

  aboutToDisappear(): void {
    this.disposed = true;
    clearTimeout(this.refreshTimer);
    this.readId++;
  }

  private currentId(): string {
    return this.path[this.path.length - 1]?.id ?? '';
  }

  private navigate(path: SubagentPathEntry[]): void {
    clearTimeout(this.refreshTimer);
    this.readId++;
    this.path = path;
    this.catalog = undefined;
    this.loading = false;
    this.checked = [];
    this.feedback = '';
    this.confirmation = undefined;
    void this.refresh(false);
  }

  private back(): void {
    if (this.stopping) return;
    if (this.confirmation) {
      this.confirmation = undefined;
    } else if (this.path.length > 1) {
      this.navigate(this.path.slice(0, -1));
    } else {
      this.onExit();
    }
  }

  private eventsChanged(): void {
    if (!this.updates.some(id => id === this.currentId() || this.catalog?.entries.some(row => row.id === id))) return;
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => { if (!this.disposed) void this.refresh(false); }, 400);
  }

  private lock(id: string): SubagentStop | undefined {
    return this.stops.find(item => item.parentId === this.currentId() && item.childId === id);
  }

  private allowed(id: string): boolean {
    return !this.readOnly && !this.archivedIds.includes(id) &&
      !this.path.some(node => this.archivedIds.includes(node.id));
  }

  private canStop(id: string): boolean {
    return !this.loading && !this.stopping && !this.lock(id) && this.allowed(id) && subagentCanStop(this.catalog, id);
  }

  private ancestorIds(): string[] {
    return [...this.parentIds, ...this.path.map(item => item.id)];
  }

  private observe(catalog: SubagentCatalog, manual: boolean): void {
    const gateway = this.gateway;
    if (!gateway) return;
    this.catalog = catalog;
    const parentId = this.currentId();
    if (manual) this.checked = [];
    for (const stop of this.stops) {
      if (stop.parentId !== parentId || stop.phase === 'sending') continue;
      if (subagentStopped(catalog, stop.childId)) {
        this.onStop(gateway, parentId, stop.childId);
        this.feedback = '主机已确认该任务停止。';
      } else if (manual && catalog.entries.some(entry => entry.id === stop.childId && !entry.issue)) {
        this.checked = [...this.checked, stop.childId];
      }
    }
  }

  private async refresh(manual: boolean): Promise<void> {
    const gateway = this.gateway;
    const parentId = this.currentId();
    if (!gateway || !parentId || this.loading || this.stopping) return;
    const request = ++this.readId;
    this.loading = true;
    this.feedback = '';
    try {
      const catalog = await gateway.subagents(parentId, this.ancestorIds());
      if (!this.disposed && this.readId === request) this.observe(catalog, manual);
    } catch (error) {
      if (!this.disposed && this.readId === request) {
        this.checked = [];
        this.feedback = error instanceof GatewayError && error.code === 'session/migration-required' ?
          issueLabel('migration-required') : '暂时无法读取子任务目录。';
      }
    } finally {
      if (!this.disposed && this.readId === request) this.loading = false;
    }
  }

  private async interrupt(row: SubagentEntry): Promise<void> {
    const gateway = this.gateway;
    const parentId = this.currentId();
    if (!gateway || !this.canStop(row.id)) return;
    const ancestors = this.ancestorIds();
    this.confirmation = undefined;
    this.stopping = true;
    this.feedback = '';
    this.checked = [];
    let sent = false;
    let phase: 'accepted' | 'unknown' = 'unknown';
    let settled = false;
    try {
      const before = await gateway.subagents(parentId, ancestors);
      if (this.disposed) return;
      this.catalog = before;
      if (!this.allowed(row.id) || !subagentCanStop(before, row.id)) {
        this.feedback = '该任务当前无法中断。';
        return;
      }
      sent = true;
      this.onStop(gateway, parentId, row.id, { parentId: parentId, childId: row.id, phase: 'sending' });
      await gateway.interruptSubagent(parentId, row.id);
      phase = 'accepted';
      if (this.disposed) return;
      const after = await gateway.subagents(parentId, ancestors);
      if (this.disposed) return;
      this.catalog = after;
      if (subagentStopped(after, row.id)) {
        settled = true;
        this.feedback = '主机已确认该任务停止。';
      }
    } catch (error) {
      settled = sent && phase === 'unknown' && error instanceof GatewayError && error.rejected;
      if (!this.disposed && (!sent || settled)) {
        this.feedback = sent ? '主机拒绝了中断请求。' : '无法核对当前任务状态，请刷新。';
      }
    } finally {
      if (sent) {
        this.onStop(gateway, parentId, row.id, settled ? undefined : { parentId: parentId, childId: row.id, phase: phase });
      }
      if (!this.disposed) this.stopping = false;
    }
  }

  private release(row: SubagentEntry): void {
    const gateway = this.gateway;
    if (!gateway || this.loading || this.stopping || !this.checked.includes(row.id) || this.lock(row.id)?.phase === 'sending') return;
    this.onStop(gateway, this.currentId(), row.id);
    this.checked = this.checked.filter(id => id !== row.id);
  }

  // 行内危险 chip（中断任务）：UiChip 的字色固定 accentText、没有 tone 参数，这里按 .mini-btn 的
  // 同一套尺寸自绘 errorSoft 底 + errorLine 描边 + error 字，只在本页用，不改共享 UiKit。
  // 1px 描边必须画在外层容器：内层 Button 同时设 border + borderRadius 时，外层 clip(true)
  // 会在四个圆角处把描边裁断（docs/harmonyos-ui-parity.md §4.5）。
  @Builder
  private dangerChip(label: () => string, controlId: string, isEnabled: () => boolean, action: () => void) {
    Column() {
      Button(label())
        .type(ButtonType.Normal)
        .height('100%')
        .padding({ left: SPACE.md, right: SPACE.md })
        .backgroundColor(Color.Transparent)
        .fontSize(FONT.button)
        .fontWeight(FontWeight.Medium)
        .fontColor(palette(this.paletteId).error)
        .enabled(isEnabled())
        .id(controlId)
        .onClick(action)
    }
    .height(CONTROL_HEIGHT.mini)
    .backgroundColor(palette(this.paletteId).errorSoft)
    .border({ width: 1, color: palette(this.paletteId).errorLine })
    .borderRadius(9)
    .clip(true)
    .opacity(isEnabled() ? 1 : 0.45)
  }

  @Builder
  private entryRow(row: SubagentEntry, index: number) {
    Column({ space: 7 }) {
      Text(row.label).fontSize(15).fontWeight(600).fontColor(palette(this.paletteId).ink)
      if (row.issue) {
        Text(issueLabel(row.issue)).id('subagent_issue_' + row.key).fontSize(14).fontColor(palette(this.paletteId).muted)
      } else {
        Text(statusLabel(row) + (row.mode === 'one-shot' ? ' · 单次任务' : row.mode === 'continuable' ? ' · 可续接' : ''))
          .id('subagent_status_' + row.id).fontSize(14).fontColor(palette(this.paletteId).muted)
        if (row.durationMs !== undefined) {
          Text('运行时长 ' + Math.floor(row.durationMs / 1000) + ' 秒').fontSize(13).fontColor(palette(this.paletteId).muted)
        }
        Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(SPACE.sm), cross: LengthMetrics.vp(6) } }) {
          UiChip({ label: '查看记录', viewId: 'open_subagent_' + row.id,
            isEnabled: !this.loading && !this.stopping, onTap: () => this.onOpen(row, this.path) })
            .id('open_subagent_' + row.id)
          if (row.expandable && this.path.length + this.parentIds.length < MAX_SUBAGENT_DEPTH) {
            UiChip({ label: '下一级', viewId: 'expand_subagent_' + row.id,
              isEnabled: !this.loading && !this.stopping,
              onTap: () => this.navigate([...this.path, { id: row.id, title: row.label, mode: row.mode }]) })
              .id('expand_subagent_' + row.id)
          }
          if (this.allowed(row.id) && subagentCanStop(this.catalog, row.id)) {
            this.dangerChip(() => '中断任务', 'stop_subagent_' + row.id, () => this.canStop(row.id),
              () => this.confirmation = row)
          }
        }.width('100%')
        if (this.lock(row.id) && !this.stopping) {
          Text(this.lock(row.id)?.phase === 'accepted' ? '主机已接受请求，正在等待状态确认。' :
            this.lock(row.id)?.phase === 'sending' ? '正在提交中断请求…' : '中断结果待确认，请刷新核对。')
            .id('subagent_stop_pending_' + row.id).fontSize(14).fontColor(palette(this.paletteId).muted)
          if (this.checked.includes(row.id)) {
            UiChip({ label: '已核对，恢复操作', viewId: 'release_subagent_' + row.id,
              isEnabled: !this.loading && !this.stopping, onTap: () => this.release(row) })
              .id('release_subagent_' + row.id)
          }
        }
      }
    }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 })
      .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
      .alignItems(HorizontalAlign.Start)
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 10 }) {
        UiIconButton({ label: '←', viewId: 'subagents_back', isEnabled: !this.stopping,
          onTap: () => this.back() }).id('close_subagents')
        Column() {
          UiPageHead({ title: '子任务', subtitle: '查看子代理进度与产物', viewId: 'subagents' }) {
            UiChip({ label: this.loading ? '刷新中…' : '刷新', viewId: 'subagents_refresh',
              isEnabled: !this.stopping && !this.loading,
              onTap: () => { void this.refresh(true); } }).id('refresh_subagents')
          }
          Text(this.path.map(node => node.title).join(' › ')).id('subagent_scope').fontSize(12)
            .fontColor(palette(this.paletteId).muted).width('100%').maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').alignItems(VerticalAlign.Center)
      if (this.feedback || this.stopping) {
        Text(this.stopping ? '正在核对任务状态…' : this.feedback).id('subagent_feedback')
          .fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
      }
      if (this.confirmation) {
        // 中断确认面板（v8 面板）：bg2 底 + 1px line + 圆角 18 + 内边距 16；
        // 标题 15/600，底部主按钮吃满剩余宽度、取消是次级 chip。
        Column({ space: SPACE.md }) {
          Text('中断「' + this.confirmation?.label + '」？').id('subagent_stop_confirmation')
            .fontSize(FONT.title).fontWeight(600).fontColor(palette(this.paletteId).ink).width('100%')
          Row({ space: SPACE.sm }) {
            UiChip({ label: '取消', viewId: 'subagent_stop_cancel',
              onTap: () => this.confirmation = undefined }).id('cancel_subagent_stop')
            UiPrimaryButton({ label: '确认中断', viewId: 'subagent_stop_confirm',
              isEnabled: !this.loading && !this.stopping,
              onTap: () => { if (this.confirmation) void this.interrupt(this.confirmation); } })
              .id('confirm_subagent_stop').layoutWeight(1)
          }.width('100%').alignItems(VerticalAlign.Center)
        }
        .width('100%')
        .padding(SPACE.xl)
        .borderRadius(18)
        .backgroundColor(palette(this.paletteId).bg2)
        .border({ width: 1, color: palette(this.paletteId).line })
        .alignItems(HorizontalAlign.Start)
      }
      if (this.catalog?.limited) {
        Text('这里只显示主机返回的前 300 项。').fontSize(13).fontColor(palette(this.paletteId).muted)
      }
      if (this.catalog && !this.catalog?.entries.length) {
        Text('暂无子任务。').id('subagent_empty').fontSize(15).fontColor(palette(this.paletteId).muted)
      }
      if ((this.catalog?.entries.length ?? 0) > 0) {
        UiGroupHead({ title: '子任务', viewId: 'subagents_head' })
      }
      List() {
        ForEach(this.catalog?.entries ?? [], (row: SubagentEntry, index: number) => {
          ListItem() { this.entryRow(row, index) }
        }, (row: SubagentEntry) => JSON.stringify(row))
      }.width('100%').layoutWeight(1)
        .borderRadius(16)
        .backgroundColor(palette(this.paletteId).surface)
        .border({ width: 1, color: palette(this.paletteId).line })
        .clip(true)
    }.width('100%').height('100%').padding(18).alignItems(HorizontalAlign.Start).constraintSize({ maxWidth: 760 })
  }
}
