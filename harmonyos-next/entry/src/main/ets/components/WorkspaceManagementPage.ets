import { LengthMetrics } from '@kit.ArkUI';
import { Connection } from '../services/ConnectionStore';
import { Session, Workspace } from '../services/Gateway';
import { WorkspaceIntent, WorkspaceWrite } from '../services/WorkspaceChanges';
import { HostFilesPage } from './HostFilesPage';
import { CONTROL_HEIGHT, FONT, PALETTE_KEY, SPACE, palette } from '../services/Appearance';
import { UiChip, UiGroupHead, UiIconButton, UiPageHead, UiPrimaryButton } from './UiKit';

type WorkspaceForm = '' | 'create' | 'rename' | 'remove';

@Component
export struct WorkspaceManagementPage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop connection: Connection = { address: '', token: '' };
  @Prop items: Workspace[] = [];
  @Prop sessions: Session[] = [];
  @Prop archivedIds: string[] = [];
  @Prop @Watch('back') backSignal: number = 0;
  @Prop busy: boolean = false;
  @Prop pending?: WorkspaceWrite = undefined;
  @Prop feedback: string = '';
  onExit: () => void = () => {};
  onRefresh: () => void = () => {};
  onRelease: () => void = () => {};
  onSubmit: (intent: WorkspaceIntent) => Promise<boolean> = async () => false;
  @State private selectedId: string = '';
  @State private form: WorkspaceForm = '';
  @State private target?: Workspace = undefined;
  @State private value: string = '';
  @State private choosingDirectory: boolean = false;
  @State private pickerBack: number = 0;

  private selected(): Workspace | undefined {
    return this.items.find(item => item.workspaceId === this.selectedId);
  }

  private label(workspace?: Workspace): string {
    return workspace?.title || workspace?.path || '未命名工作区';
  }

  private sessionLabel(id: string): string {
    const session = this.sessions.find(item => item.sessionId === id);
    const label = session?.title?.trim() || session?.name?.trim() || id;
    return this.archivedIds.includes(id) ? label + '（已归档）' : label;
  }

  private canWrite(): boolean {
    return !this.busy && this.pending === undefined;
  }

  private edit(form: WorkspaceForm, workspace?: Workspace): void {
    if (!this.canWrite()) return;
    this.target = workspace ? { workspaceId: workspace.workspaceId, title: workspace.title, path: workspace.path,
      sessionIds: workspace.sessionIds?.slice() } : undefined;
    this.value = form === 'rename' ? workspace?.title ?? '' : '';
    this.form = form;
  }

  private closeForm(): void {
    this.form = '';
    this.target = undefined;
    this.value = '';
  }

  private back(): void {
    if (this.busy) return;
    if (this.choosingDirectory) {
      this.pickerBack++;
    } else if (this.form) {
      this.closeForm();
    } else if (this.selectedId) {
      this.selectedId = '';
    } else {
      this.onExit();
    }
  }

  private async submitForm(): Promise<void> {
    if (!this.form || !this.canWrite()) return;
    const intent: WorkspaceIntent = { action: this.form, workspaceId: this.target?.workspaceId, value: this.value,
      previousTitle: this.target?.title, previousMembers: this.target?.sessionIds };
    if (await this.onSubmit(intent)) this.closeForm();
  }

  private move(workspaceId: string, direction: number, sessionId?: string): void {
    if (!this.canWrite()) return;
    void this.onSubmit({ action: sessionId ? 'session-order' : 'workspace-order',
      workspaceId: workspaceId, sessionId: sessionId, direction: direction });
  }

  // 行内危险 chip（移除登记）：UiChip 的字色固定 accentText、没有 tone 参数，这里按 .mini-btn 的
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
  private controls() {
    Row({ space: 10 }) {
      UiIconButton({ label: '←', viewId: 'workspaces_back', isEnabled: !this.busy,
        onTap: () => this.back() }).id('workspace_manager_back')
      Column() {
        UiPageHead({ title: this.selectedId ? '区内会话顺序' : '工作区', subtitle: '登记、改名、排序与释放工作区',
          viewId: 'workspaces' }) {
          UiChip({ label: this.busy ? '正在核对…' : '刷新', viewId: 'workspaces_refresh',
            isEnabled: !this.busy, onTap: () => this.onRefresh() }).id('refresh_workspaces')
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.width('100%').alignItems(VerticalAlign.Center)
    if (this.feedback || this.pending) {
      Column({ space: SPACE.sm }) {
        if (this.feedback) {
          Text(this.feedback).id('workspace_feedback').fontSize(14).fontColor(palette(this.paletteId).ink)
        }
        if (this.pending?.phase === 'unknown') {
          Text('请先刷新核对，再进行下一项变更。').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
          if (this.pending?.receiptId) {
            Text('回执 ' + this.pending?.receiptId).fontSize(FONT.caption).fontColor(palette(this.paletteId).muted).copyOption(CopyOptions.LocalDevice)
          }
          if (this.pending?.checked) {
            UiChip({ label: '以当前列表为准', viewId: 'workspace_release', isEnabled: !this.busy,
              onTap: () => this.onRelease() }).id('release_workspace_write')
          }
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(SPACE.lg)
        .backgroundColor(palette(this.paletteId).bg2).borderRadius(16)
        .border({ width: 1, color: palette(this.paletteId).line })
    }
  }

  @Builder
  private editor() {
    Column({ space: SPACE.md }) {
      Text(this.form === 'create' ? '登记工作区' : this.form === 'rename' ? '修改名称' : '移除工作区登记')
        .fontSize(FONT.title).fontWeight(600).fontColor(palette(this.paletteId).ink).width('100%')
      if (this.form === 'remove') {
        Text(this.label(this.target)).fontSize(FONT.title).fontColor(palette(this.paletteId).ink).width('100%')
        Text('会话、主机目录和文件会保留。移除后，该工作区会从主机的工作区列表消失。')
          .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
      } else {
        TextInput({ text: this.value, placeholder: this.form === 'create' ? '主机上的绝对目录路径' : '工作区名称' })
          .id('workspace_editor_input').maxLength(this.form === 'create' ? 4096 : 160)
          .height(CONTROL_HEIGHT.input).fontSize(FONT.title)
          .fontColor(palette(this.paletteId).ink)
          .placeholderColor(palette(this.paletteId).muted)
          .padding({ left: SPACE.lg, right: SPACE.lg })
          .backgroundColor(palette(this.paletteId).bg2)
          .border({ width: 1, color: palette(this.paletteId).line })
          .borderRadius(12)
          .enabled(this.canWrite()).onChange(value => this.value = value)
        if (this.form === 'create') {
          Row() {
            UiChip({ label: '浏览主机目录', viewId: 'workspace_browse', isEnabled: this.canWrite(),
              onTap: () => this.choosingDirectory = true }).id('browse_workspace_directory')
          }.width('100%')
        }
      }
      Row({ space: SPACE.sm }) {
        UiChip({ label: '取消', viewId: 'workspace_editor_cancel', isEnabled: !this.busy,
          onTap: () => this.closeForm() })
        UiPrimaryButton({ label: this.form === 'remove' ? '确认移除' : this.form === 'rename' ? '保存名称' : '登记',
          viewId: 'workspace_editor_submit',
          isEnabled: this.canWrite() && (this.form === 'remove' || this.value.trim().length > 0),
          onTap: () => { void this.submitForm(); } }).id('submit_workspace_editor').layoutWeight(1)
      }.width('100%').alignItems(VerticalAlign.Center)
    }.width('100%').padding(SPACE.xl).alignItems(HorizontalAlign.Start)
      .backgroundColor(palette(this.paletteId).bg2).borderRadius(18)
      .border({ width: 1, color: palette(this.paletteId).line })
  }

  @Builder
  private workspaceRows() {
    Row() {
      UiPrimaryButton({ label: '登记工作区', viewId: 'workspace_create', isEnabled: this.canWrite(),
        onTap: () => this.edit('create') }).id('add_workspace')
    }.width('100%')
    if (!this.items.length) {
      Text(this.busy ? '正在读取工作区…' : '主机暂无工作区。').fontSize(15).fontColor(palette(this.paletteId).muted)
    }
    if (this.items.length) {
      UiGroupHead({ title: '工作区列表', viewId: 'workspace_list_head' })
    }
    List() {
      ForEach(this.items, (item: Workspace, index: number) => {
        ListItem() {
          Column({ space: 8 }) {
            Text(this.label(item)).fontSize(15).fontWeight(600).fontColor(palette(this.paletteId).ink)
            if (item.path && item.path !== this.label(item)) {
              Text(item.path).fontSize(13).fontColor(palette(this.paletteId).muted).copyOption(CopyOptions.LocalDevice)
            }
            Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(SPACE.sm), cross: LengthMetrics.vp(SPACE.sm) } }) {
              UiChip({ label: '会话顺序', viewId: 'workspace_sessions_' + item.workspaceId, isEnabled: !this.busy,
                onTap: () => this.selectedId = item.workspaceId }).id('workspace_sessions_' + item.workspaceId)
              UiChip({ label: '改名', viewId: 'workspace_rename_' + item.workspaceId, isEnabled: this.canWrite(),
                onTap: () => this.edit('rename', item) }).id('rename_workspace_' + item.workspaceId)
              UiChip({ label: '上移', viewId: 'workspace_up_' + item.workspaceId,
                isEnabled: this.canWrite() && index > 0,
                onTap: () => this.move(item.workspaceId, -1) }).id('workspace_up_' + item.workspaceId)
              UiChip({ label: '下移', viewId: 'workspace_down_' + item.workspaceId,
                isEnabled: this.canWrite() && index + 1 < this.items.length,
                onTap: () => this.move(item.workspaceId, 1) }).id('workspace_down_' + item.workspaceId)
              this.dangerChip(() => '移除登记', 'remove_workspace_' + item.workspaceId, () => this.canWrite(),
                () => this.edit('remove', item))
            }.width('100%')
          }.width('100%').alignItems(HorizontalAlign.Start)
            .padding({ left: 14, right: 14, top: 12, bottom: 12 })
            .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
        }
      }, (item: Workspace, index: number) => item.workspaceId + ':' + index + ':' + this.label(item))
    }.layoutWeight(1).width('100%')
      .borderRadius(16)
      .backgroundColor(palette(this.paletteId).surface)
      .border({ width: 1, color: palette(this.paletteId).line })
      .clip(true)
  }

  @Builder
  private sessionRows() {
    Text(this.label(this.selected())).fontSize(15).fontWeight(600).fontColor(palette(this.paletteId).ink)
    if (!this.selected()) {
      Text('该工作区已从主机移除。').fontSize(15).fontColor(palette(this.paletteId).muted)
    } else if (!this.selected()?.sessionIds?.length) {
      Text('暂无可排序的会话。').fontSize(15).fontColor(palette(this.paletteId).muted)
    }
    if (this.selected()?.sessionIds?.length) {
      UiGroupHead({ title: '区内会话', viewId: 'workspace_sessions_head' })
    }
    List() {
      ForEach(this.selected()?.sessionIds ?? [], (id: string, index: number) => {
        ListItem() {
          Row({ space: 8 }) {
            Text(this.sessionLabel(id)).fontSize(16).fontColor(palette(this.paletteId).ink).layoutWeight(1)
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
            UiChip({ label: '上移', viewId: 'workspace_session_up_' + id,
              isEnabled: this.canWrite() && index > 0,
              onTap: () => this.move(this.selectedId, -1, id) }).id('workspace_session_up_' + id)
            UiChip({ label: '下移', viewId: 'workspace_session_down_' + id,
              isEnabled: this.canWrite() && index + 1 < (this.selected()?.sessionIds?.length ?? 0),
              onTap: () => this.move(this.selectedId, 1, id) }).id('workspace_session_down_' + id)
          }.width('100%')
            .padding({ left: 14, right: 14, top: 10, bottom: 10 })
            .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
        }
      }, (id: string, index: number) => id + ':' + index + ':' + this.sessionLabel(id))
    }.layoutWeight(1).width('100%')
      .borderRadius(16)
      .backgroundColor(palette(this.paletteId).surface)
      .border({ width: 1, color: palette(this.paletteId).line })
      .clip(true)
  }

  build() {
    if (this.choosingDirectory) {
      HostFilesPage({ connection: this.connection, initialPath: this.value, pickingDirectory: true,
        backSignal: this.pickerBack, onExit: () => this.choosingDirectory = false,
        onChooseDirectory: (path: string) => { this.value = path; this.choosingDirectory = false; } })
    } else {
      Column({ space: 12 }) {
        this.controls()
        if (this.form) {
          Scroll() {
            this.editor()
          }.width('100%').layoutWeight(1).align(Alignment.Top)
        } else if (this.selectedId) {
          this.sessionRows()
        } else {
          this.workspaceRows()
        }
      }.id('workspace_manager').width('100%').height('100%').constraintSize({ maxWidth: 760 })
        .padding(18).alignItems(HorizontalAlign.Start)
    }
  }
}
