import { Connection } from '../services/ConnectionStore';
import { Session, Workspace } from '../services/Gateway';
import { WorkspaceIntent, WorkspaceWrite } from '../services/WorkspaceChanges';
import { HostFilesPage } from './HostFilesPage';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { UiChip, UiGroupHead, UiIconButton, UiPageHead } from './UiKit';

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
      Column({ space: 8 }) {
        if (this.feedback) {
          Text(this.feedback).id('workspace_feedback').fontSize(14).fontColor(palette(this.paletteId).ink)
        }
        if (this.pending?.phase === 'unknown') {
          Text('请先刷新核对，再进行下一项变更。').fontSize(14).fontColor(palette(this.paletteId).muted)
          if (this.pending?.receiptId) {
            Text('回执 ' + this.pending?.receiptId).fontSize(12).fontColor(palette(this.paletteId).muted).copyOption(CopyOptions.LocalDevice)
          }
          if (this.pending?.checked) {
            Button('以当前列表为准').id('release_workspace_write').type(ButtonType.Normal)
              .enabled(!this.busy).onClick(() => this.onRelease())
          }
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(12).backgroundColor(palette(this.paletteId).bubble).borderRadius(12)
    }
  }

  @Builder
  private editor() {
    Column({ space: 10 }) {
      Text(this.form === 'create' ? '登记工作区' : this.form === 'rename' ? '修改名称' : '移除工作区登记')
        .fontSize(15).fontWeight(600).fontColor(palette(this.paletteId).ink)
      if (this.form === 'remove') {
        Text(this.label(this.target)).fontSize(15).fontColor(palette(this.paletteId).ink)
        Text('会话、主机目录和文件会保留。移除后，该工作区会从主机的工作区列表消失。')
          .fontSize(14).fontColor(palette(this.paletteId).muted)
      } else {
        TextInput({ text: this.value, placeholder: this.form === 'create' ? '主机上的绝对目录路径' : '工作区名称' })
          .id('workspace_editor_input').maxLength(this.form === 'create' ? 4096 : 160)
          .enabled(this.canWrite()).onChange(value => this.value = value)
        if (this.form === 'create') {
          Button('浏览主机目录').id('browse_workspace_directory').type(ButtonType.Normal)
            .enabled(this.canWrite()).onClick(() => this.choosingDirectory = true)
        }
      }
      Row({ space: 8 }) {
        Button('取消').type(ButtonType.Normal).enabled(!this.busy).onClick(() => this.closeForm())
        Button(this.form === 'remove' ? '确认移除' : this.form === 'rename' ? '保存名称' : '登记')
          .id('submit_workspace_editor').backgroundColor(palette(this.paletteId).accent)
          .enabled(this.canWrite() && (this.form === 'remove' || this.value.trim().length > 0))
          .onClick(() => { void this.submitForm(); })
      }
    }.width('100%').padding(14).alignItems(HorizontalAlign.Start).backgroundColor(palette(this.paletteId).surface).borderRadius(palette(this.paletteId).radius).border({ width: 1, color: palette(this.paletteId).line })
  }

  @Builder
  private workspaceRows() {
    Button('登记工作区').id('add_workspace').backgroundColor(palette(this.paletteId).accent)
      .enabled(this.canWrite()).onClick(() => this.edit('create'))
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
            Flex({ wrap: FlexWrap.Wrap }) {
              Button('会话顺序').id('workspace_sessions_' + item.workspaceId).type(ButtonType.Normal)
                .enabled(!this.busy).onClick(() => this.selectedId = item.workspaceId)
              Button('改名').id('rename_workspace_' + item.workspaceId).type(ButtonType.Normal)
                .enabled(this.canWrite()).onClick(() => this.edit('rename', item))
              Button('上移').id('workspace_up_' + item.workspaceId).type(ButtonType.Normal)
                .enabled(this.canWrite() && index > 0).onClick(() => this.move(item.workspaceId, -1))
              Button('下移').id('workspace_down_' + item.workspaceId).type(ButtonType.Normal)
                .enabled(this.canWrite() && index + 1 < this.items.length).onClick(() => this.move(item.workspaceId, 1))
              Button('移除登记').id('remove_workspace_' + item.workspaceId).type(ButtonType.Normal)
                .enabled(this.canWrite()).onClick(() => this.edit('remove', item))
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
            Button('上移').id('workspace_session_up_' + id).type(ButtonType.Normal)
              .enabled(this.canWrite() && index > 0).onClick(() => this.move(this.selectedId, -1, id))
            Button('下移').id('workspace_session_down_' + id).type(ButtonType.Normal)
              .enabled(this.canWrite() && index + 1 < (this.selected()?.sessionIds?.length ?? 0))
              .onClick(() => this.move(this.selectedId, 1, id))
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
