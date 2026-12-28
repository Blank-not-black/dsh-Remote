import { UI_LANGUAGE, uiLabel } from '../services/UiLabels';
import { util } from '@kit.ArkTS';
import { image } from '@kit.ImageKit';
import { previewImageBytes } from '../services/ChatImages';
import { customIcon } from '../services/CustomSkinLibrary';
import { ExtensionGraphic } from './ExtensionGraphic';
import type { Connection } from '../services/ConnectionStore';
import { Gateway, GatewayError, Workspace, Session } from '../services/Gateway';
import type { SubagentEntry } from '../services/Subagents';
import { SkillMatch, skillMatches, ToolLink, ToolRow, ToolView, filterToolRows, skillDocument, toolRows } from '../services/HostTools';
import { ExtensionInfo, ExtensionLine, RenderedExtension, ExtensionChoice, ExtensionField, ExtensionReply, extensionItems,
  actionReceipt, receiptSummary, editExtension, MonitorPoint, MonitorTrend, monitorHistory, monitorTrend, monitorButton,
  extensionView } from '../services/ToolExtensions';
import { FONT, PALETTE_KEY, palette } from '../services/Appearance';
import { UiChip, UiGroup, UiGroupHead, UiIconButton, UiPageHead, UiRow } from './UiKit';
import { ServiceControlPanel, DoctorPanel } from './HostToolPanels';

function toolTitle(view: ToolView): string {
  if (view === 'skills') return '技能中心';
  if (view === 'teams') return '智能体团队';
  if (view === 'tasks') return '任务看板';
  if (view === 'service') return 'DSH 服务';
  if (view === 'doctor') return 'AI 诊断';
  if (view === 'extensions') return '自定义页面';
  return '主机工具';
}
function toolError(error: Error): string {
  if (error instanceof GatewayError) {
    if (error.status === 401 || error.status === 403) return '主机拒绝访问，请核对本机授权。';
    if (error.status === 404 || error.status === 405) return '主机未提供此接口，请核对 Remote 版本和插件状态。';
    if (error.status === 409) return '内容已变化，请返回列表重新读取。';
  }
  if (error.message === 'UNAVAILABLE') return '此功能暂不可用。请在插件中心核对安装、启用和运行状态。';
  if (error.message === 'CHANGED') return '内容已变化，请返回列表重新读取。';
  if (error.message === 'RESPONSE') return '主机返回的数据不匹配，请刷新或核对插件版本。';
  return '读取失败，请检查连接后重试。';
}

@Component
export struct HostToolsPage {
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop connection: Connection = { address: '', token: '' };
  @Prop @Watch('back') backSignal: number = 0;
  initial: ToolView = 'home';
  owner?: Gateway;
  workspaceId: string = '';
  isCurrent: () => boolean = () => false;
  onMember: (parent: Session, child: SubagentEntry) => void = () => {};
  onOpen: (session: Session) => void = () => {};
  onExit: () => void = () => {};
  @State private view: ToolView = 'home';
  @State private busy: boolean = false;
  @State private note: string = '';
  @State private workspaces: Workspace[] = [];
  @State private scope: string = '';
  @State private archived: boolean = false;
  @State private query: string = '';
  @State private filter: string = '';
  @State private rows: ToolRow[] = [];
  @State private count: number = 24;
  @State private partial: boolean = false;
  @State private selected?: ToolRow = undefined;
  @State private document: string = '';
  @State private documentQuery: string = '';
  @State private hits: SkillMatch[] = [];
  @State private extensions: ExtensionInfo[] = [];
  @State private extension?: ExtensionInfo = undefined;
  @State private artwork?: image.PixelMap = undefined;
  @State private artworkIndex: number = -1;
  @State @Watch('clearArtwork') private snapshot?: RenderedExtension = undefined;
  @State private samples: MonitorPoint[] = [];
  @State private paused: boolean = false;
  @State private pendingId: string = '';
  @State private reviewIndex: number = -1;
  @State private leavePending: boolean = false;
  @State private stale: boolean = false;
  @State private editVersion: number = 0;
  private floorRevision: number = 0;
  private watcher?: Gateway;
  private watchTimer: number = -1;
  private reader?: Gateway;
  private generation: number = 0;
  private mounted: boolean = false;
  private readonly scroll: Scroller = new Scroller();

  aboutToAppear(): void {
    this.mounted = true;
    this.view = this.initial;
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.release();
  }

  private release(): void {
    this.generation++;
    this.stopWatch();
    this.samples = [];
    this.paused = false;
    this.clearArtwork();
    this.reviewIndex = -1;
    this.pendingId = '';
    this.stale = false;
    this.floorRevision = 0;
    this.leavePending = false;
    this.busy = false;
    this.reader?.close();
    this.reader = undefined;
    const page = this.snapshot;
    this.snapshot = undefined;
    if (page && this.owner) void this.owner.extensionClose(page).catch(() => {});
  }

  private valid(generation: number): boolean {
    return this.mounted && generation === this.generation && this.isCurrent();
  }

  private back(): void {
    if (!this.mounted) return;
    if (this.reviewIndex >= 0) {
      this.cancelReview();
      return;
    }
    if (this.pendingId) {
      this.leavePending = true;
      this.scroll.scrollEdge(Edge.Top);
      return;
    }
    this.release();
    this.note = '';
    if (this.selected || this.extension) {
      this.selected = undefined;
      this.extension = undefined;
      this.documentQuery = '';
      this.hits = [];
      this.document = '';
      return;
    }
    if (this.view === this.initial) {
      this.mounted = false;
      this.onExit();
    } else {
      this.view = this.initial;
      this.rows = [];
      this.extensions = [];
      this.scroll.scrollEdge(Edge.Top);
    }
  }

  private choose(view: ToolView): void {
    if (!this.mounted || !this.isCurrent()) return;
    this.release();
    this.view = view;
    this.archived = false;
    this.note = '';
    this.scope = this.workspaceId;
    this.workspaces = [];
    this.query = '';
    this.filter = '';
    this.count = 24;
    this.partial = false;
    this.scroll.scrollEdge(Edge.Top);
    if (view === 'skills' || view === 'teams' || view === 'tasks' || view === 'extensions') void this.reload();
  }

  private async reload(): Promise<void> {
    if (this.busy || !this.mounted || !this.isCurrent()) return;
    const generation = ++this.generation;
    const reader = new Gateway(this.connection);
    this.reader = reader;
    this.busy = true;
    this.note = '';
    this.rows = [];
    this.extensions = [];
    this.partial = false;
    this.count = 24;
    try {
      if (this.view === 'extensions') {
        const items = extensionItems(await reader.extensionIndex());
        if (this.valid(generation)) this.extensions = items;
        return;
      }
      if (this.view !== 'skills') {
        const scopes = await reader.workspaces();
        if (!this.valid(generation)) return;
        this.workspaces = scopes.filter(item => !!item.workspaceId);
        if (!this.workspaces.length) {
          this.note = '请在「更多 → 工作区」登记主机目录。';
          return;
        }
        if (!this.workspaces.some(item => item.workspaceId === this.scope)) {
          this.scope = this.workspaces[0].workspaceId;
        }
      }
      const result = await reader.toolCatalog(this.view, this.scope, this.archived);
      if (!this.valid(generation)) return;
      const list = toolRows(this.view, result, this.scope, this.archived);
      this.rows = list.rows;
      this.partial = list.truncated;
    } catch (error) {
      if (this.valid(generation)) this.note = toolError(error as Error);
    } finally {
      reader.close();
      if (this.valid(generation)) this.busy = false;
    }
  }

  private async inspect(row: ToolRow): Promise<void> {
    if (this.busy || !this.mounted || !this.isCurrent()) return;
    this.selected = row;
    this.note = '';
    this.scroll.scrollEdge(Edge.Top);
    if (this.view !== 'skills') return;
    this.documentQuery = '';
    this.hits = [];
    this.document = '';
    const generation = ++this.generation;
    const reader = new Gateway(this.connection);
    this.reader = reader;
    this.busy = true;
    try {
      const body = skillDocument(await reader.toolSkill(row.id), row.id);
      if (this.valid(generation)) this.document = body;
    } catch (error) {
      if (this.valid(generation)) this.note = toolError(error as Error);
    } finally {
      reader.close();
      if (this.valid(generation)) this.busy = false;
    }
  }

  private async openLinked(id: string, child: string = ''): Promise<void> {
    const source = this.selected;
    if (this.busy || !this.isCurrent() || !source || !id || !this.scope) return;
    if (source.sessionId !== id && !(this.view === 'tasks' && source.executions?.some(row => row.id === id))) return;
    if (child && (this.view !== 'teams' || this.archived || child === id || !source.members?.some(row => row.id === child))) return;
    const generation = ++this.generation;
    const reader = new Gateway(this.connection);
    this.reader = reader;
    this.busy = true;
    this.note = '';
    try {
      const list = await reader.sessions();
      if (!this.valid(generation)) return;
      const folders = await reader.workspaces();
      if (!this.valid(generation)) return;
      const workspace = folders.find(row => row.workspaceId === this.scope);
      const session = list.find(row => row.sessionId === id && !row.parentSessionId && row.origin !== 'subagent');
      if (!session || !workspace || (session.workspaceId ? session.workspaceId !== this.scope :
        !workspace.sessionIds?.includes(id))) {
        this.note = '无法在当前工作区确认此会话。';
        return;
      }
      if (child) {
        const roster = await reader.subagents(id, [id]);
        if (!this.valid(generation) || this.view !== 'teams' || this.selected?.id !== source.id) return;
        const matches = roster.entries.filter(row => row.id === child);
        if (!roster.parentAvailable || matches.length !== 1 || matches[0].issue) {
          this.note = '成员已不在队长的子任务目录中，请刷新团队。';
          return;
        }
        this.onMember(session, matches[0]);
        return;
      }
      this.onOpen(session);
    } catch (error) {
      if (this.valid(generation)) this.note = toolError(error as Error);
    } finally {
      reader.close();
      if (this.valid(generation)) this.busy = false;
    }
  }

  private clearArtwork(): void {
    const old = this.artwork;
    this.artwork = undefined;
    this.artworkIndex = -1;
    if (old) void old.release().catch(() => {});
  }

  private async showArtwork(index: number): Promise<void> {
    const page = this.snapshot;
    if (!page || !page.lines[index]?.resource || !this.valid(this.generation) || this.locked()) return;
    if (this.artworkIndex === index) {
      this.clearArtwork();
      return;
    }
    this.stopWatch();
    this.clearArtwork();
    const generation = ++this.generation;
    const reader = new Gateway(this.connection);
    this.reader = reader;
    this.busy = true;
    try {
      const data = await reader.extensionImage(page, index);
      if (!this.valid(generation)) return;
      const pixel = await previewImageBytes(data.data, data.mime);
      if (!this.valid(generation)) {
        void pixel.release().catch(() => {});
        return;
      }
      this.artworkIndex = index;
      this.artwork = pixel;
    } catch {
      if (this.valid(generation)) this.note = '图片不可用，请检查插件授权和文件格式。';
    } finally {
      reader.close();
      if (this.valid(generation)) {
        this.busy = false;
        this.reader = undefined;
        this.scheduleWatch();
      }
    }
  }

  private locked(): boolean {
    return this.busy || this.reviewIndex >= 0 || !!this.pendingId || this.stale;
  }

  private stopWatch(): void {
    clearTimeout(this.watchTimer);
    this.watcher?.close();
    this.watcher = undefined;
  }

  private scheduleWatch(delay: number = 800): void {
    this.stopWatch();
    const generation = this.generation;
    if (!this.snapshot || !this.extension || this.locked() || !this.valid(generation)) return;
    if (this.samples.length) {
      if (!this.paused) this.watchTimer = setTimeout(() => {
        if (this.valid(generation) && !this.paused && !this.locked()) this.sample();
      }, 3000);
      return;
    }
    if (!this.extension.changes) return;
    this.watchTimer = setTimeout(() => { void this.watchPage(); }, delay);
  }

  private sample(): void {
    if (!this.snapshot || !this.extension || !this.samples.length || this.locked() || !this.valid(this.generation)) return;
    const index = monitorButton(this.extension, this.snapshot);
    if (index >= 0) void this.readExtension(this.extension, index);
  }

  private async watchPage(): Promise<void> {
    const snapshot = this.snapshot;
    const info = this.extension;
    const generation = this.generation;
    if (this.locked() || !this.valid(generation) || !snapshot || !info?.changes) return;
    const reader = new Gateway(this.connection);
    this.watcher = reader;
    try {
      const events = await reader.extensionEvents(snapshot);
      if (this.watcher !== reader || !this.valid(generation) || this.locked()) return;
      if (events.ok !== true || events.extensionId !== snapshot.id || events.pageId !== snapshot.pageId ||
        !Number.isSafeInteger(events.revision) || events.revision < snapshot.revision) throw new Error('RESPONSE');
      if (events.gap || events.revision > snapshot.revision) {
        const result = await reader.extensionPage(info, snapshot.pageId);
        if (this.watcher !== reader || !this.valid(generation) || this.locked() || !this.snapshot) return;
        const page = extensionView(result, info, snapshot.pageId, events.revision, this.snapshot.edits);
        this.samples = monitorHistory(this.samples, info, page);
        this.snapshot = page;
      }
      this.scheduleWatch();
    } catch (error) {
      if (this.watcher === reader && this.valid(generation)) {
        this.stale = true;
        this.note = '页面同步中断，请刷新后再操作。';
      }
    } finally {
      reader.close();
      if (this.watcher === reader) this.watcher = undefined;
    }
  }

  private changeField(index: number, path: string, value: Object): void {
    const page = this.snapshot;
    const field = page?.lines[index]?.control;
    if (!page || !this.extension || this.locked() || !this.valid(this.generation) || !field || field.path !== path ||
      field.disabled || field.value === value) return;
    try {
      this.snapshot = editExtension(page, this.extension, field.path, value);
      this.note = '';
    } catch {
      this.editVersion++;
      this.note = '输入无效或内容过长。';
    }
  }

  private selectAction(index: number): void {
    const page = this.snapshot;
    const info = this.extension;
    const line = page?.lines[index];
    const command = line?.command;
    if (!this.valid(this.generation) || !page || !info || this.locked() || !command || line?.disabled) return;
    if (command.kind === 'set' && command.value !== undefined) {
      try {
        this.snapshot = editExtension(page, info, command.target, command.value);
        this.editVersion++;
        this.note = '';
      } catch {
        this.note = '页面不支持此操作。';
      }
    } else if (command.kind === 'write' || (command.kind === 'read' && Object.keys(command.params).length > 0)) {
      this.stopWatch();
      this.reviewIndex = index;
      this.scroll.scrollEdge(Edge.Top);
    } else if (command.kind === 'refresh') void this.readExtension(info);
    else if (command.kind === 'read') void this.readExtension(info, index);
  }

  private cancelReview(): void {
    this.reviewIndex = -1;
    this.leavePending = false;
    this.scheduleWatch();
  }

  private async readExtension(info: ExtensionInfo, index: number = -1, query: boolean = false): Promise<void> {
    const current = this.snapshot;
    if (this.busy || !this.valid(this.generation) || info.reason || (current && current.id !== info.id)) return;
    if (query ? !this.pendingId || !current : !!this.pendingId || this.reviewIndex >= 0 && index !== this.reviewIndex) return;
    const action = current?.lines[index]?.command;
    const confirmed = index >= 0 && this.reviewIndex === index;
    if (index >= 0 && (!current || !action || this.stale ||
      (!confirmed && (action.kind !== 'read' || Object.keys(action.params).length > 0)))) return;
    this.stopWatch();
    this.reviewIndex = -1;
    this.leavePending = false;
    const generation = ++this.generation;
    const reader = new Gateway(this.connection);
    this.reader = reader;
    this.busy = true;
    this.note = '';
    this.extension = info;
    let floor = Math.max(this.floorRevision, current?.revision ?? 0);
    let received = false;
    const sampling = this.samples.length > 0 && index >= 0;
    if (!sampling) this.scroll.scrollEdge(Edge.Top);
    try {
      if (current && (index >= 0 || query)) {
        let receipt: ExtensionReply;
        if (query) {
          const status = await reader.extensionStatus(current, this.pendingId);
          if (!this.valid(generation)) return;
          if (status.ok !== true || status.found !== true || !status.receipt) throw new Error('UNKNOWN');
          receipt = status.receipt;
        } else {
          this.pendingId = util.generateRandomUUID();
          receipt = await reader.extensionAction(info, current, index, this.pendingId, confirmed);
          if (!this.valid(generation)) return;
        }
        const outcome = actionReceipt(receipt, current, this.pendingId);
        if (this.samples.length && outcome !== 'completed') this.paused = true;
        if (outcome === 'processing') {
          this.note = '主机处理中，可稍后查询结果。';
          return;
        }
        this.pendingId = '';
        received = true;
        floor = receipt.revision ?? floor;
        this.floorRevision = floor;
        const message = outcome === 'completed' ? '操作已完成' : outcome === 'rejected' ? '主机拒绝操作' : '操作失败';
        if (!sampling || outcome !== 'completed') this.note = uiLabel(message, this.uiLanguage) + '  ' + receiptSummary(receipt);
      }
      const result = await reader.extensionPage(info, current?.pageId);
      const page = extensionView(result, info, current?.pageId, floor, current?.edits);
      if (this.valid(generation)) {
        this.samples = monitorHistory(this.samples, info, page);
        this.snapshot = page;
        this.stale = false;
      } else if (!current && this.owner) void this.owner.extensionClose(page).catch(() => {});
    } catch (error) {
      if (!this.valid(generation)) return;
      const failure = error as GatewayError;
      if (this.samples.length) this.paused = true;
      if (this.pendingId && !query && failure instanceof GatewayError &&
        [400, 401, 403, 404, 405, 409, 410, 413, 422].includes(failure.status ?? 0)) {
        this.pendingId = '';
        this.stale = failure.status !== 400 && failure.status !== 422;
        this.note = failure.status === 409 ? '页面已过期，请刷新后核对。' :
          failure.status === 403 ? '主机拒绝操作，请核对设备和插件权限。' : '操作未被接受，请检查参数或权限。';
      } else if (this.pendingId) {
        this.note = '结果待确认，请查询原请求。不会自动重发。';
      } else {
        this.stale = !!current;
        this.note = received ? this.note + '  ' + uiLabel('页面同步中断，请刷新后再操作。', this.uiLanguage) :
          toolError(error as Error);
      }
    } finally {
      reader.close();
      if (this.valid(generation)) {
        this.busy = false;
        this.reader = undefined;
        this.scheduleWatch();
      }
    }
  }

  private controls(): string[] {
    if (this.view === 'skills') return ['允许', '停用', '未知'];
    if (this.view === 'tasks') return ['待安排', '待执行', '运行中', '已完成', '失败'];
    return [];
  }

  private matches(): ToolRow[] {
    return filterToolRows(this.rows, this.query, this.filter, this.archived);
  }

  private chooseScope(id: string): void {
    if (this.scope === id || this.busy) return;
    this.scope = id;
    this.filter = '';
    this.query = '';
    void this.reload();
  }

  @Builder
  private home() {
    UiGroupHead({ title: '插件视图', viewId: 'host_view_list' })
    UiGroup({ viewId: 'host_view_list' }) {
      UiRow({ controlId: 'tool_skills', title: '技能中心', description: '搜索已安装的技能，查阅适用场景和正文',
        symbol: 'magnifyingglass', onTap: () => this.choose('skills') })
      UiRow({ controlId: 'tool_teams', title: '智能体团队', description: '成员状态、任务依赖和交付检查',
        symbol: 'square_stack_3d', first: false, onTap: () => this.choose('teams') })
      UiRow({ controlId: 'tool_tasks', title: '任务看板', description: '计划、执行结果与独立验收',
        symbol: 'clock', first: false, onTap: () => this.choose('tasks') })
      UiRow({ controlId: 'tool_extensions', iconImage: customIcon(this.paletteId, 'pages'), title: '自定义页面', description: '打开插件页面，查看数据或填写表单',
        symbol: 'square_stack_3d', first: false, onTap: () => this.choose('extensions') })
    }
    UiGroupHead({ title: '运行与排障', viewId: 'host_support' })
    UiGroup({ viewId: 'host_support' }) {
      UiRow({ controlId: 'tool_doctor', title: 'AI 诊断', description: '先预览，再新建独立诊断会话',
        symbol: 'magnifyingglass', onTap: () => this.choose('doctor') })
      UiRow({ controlId: 'tool_service', title: 'DSH 服务', description: '查看状态，按需启动或重启',
        symbol: 'square_stack_3d', first: false, onTap: () => this.choose('service') })
    }
    Text(uiLabel('在使用电脑操作的会话中，打开会话菜单可查看「电脑画面」。', this.uiLanguage))
      .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
  }

  @Builder
  private catalog() {
    if (this.workspaces.length) {
      Scroll() {
        Row({ space: 6 }) {
          ForEach(this.workspaces, (item: Workspace, index: number) => {
            UiChip({ label: item.title || item.path || item.workspaceId, literal: true, viewId: 'host_scope_' + index,
              current: this.scope === item.workspaceId, isEnabled: !this.busy,
              onTap: () => this.chooseScope(item.workspaceId) })
          }, (item: Workspace) => item.workspaceId)
        }
      }.scrollable(ScrollDirection.Horizontal).width('100%')
    }
    TextInput({ text: this.query, placeholder: uiLabel('搜索名称或说明', this.uiLanguage) }).id('host_filter').maxLength(100)
      .fontColor(palette(this.paletteId).ink).backgroundColor(palette(this.paletteId).surface)
      .onChange(value => { this.query = value; this.count = 24; })
    Flex({ wrap: FlexWrap.Wrap }) {
      ForEach(this.controls(), (choice: string) => {
        UiChip({ label: this.view === 'skills' ? '模型' + choice : choice, viewId: 'tool_filter_' + choice,
          current: choice === this.filter, onTap: () => { this.filter = choice === this.filter ? '' : choice; this.count = 24; } })
          .margin(3)
      })
      if (this.view !== 'skills') {
        UiChip({ label: this.view === 'teams' ? '查看归档' : '包含归档', viewId: 'host_archive',
          current: this.archived, isEnabled: !this.busy, onTap: () => {
            this.archived = !this.archived;
            this.count = 24;
            if (this.view === 'teams') void this.reload();
          } }).margin(3)
      }
    }.width('100%')
    if (!this.busy && !this.note) {
      Text('显示 ' + this.matches().length + ' / ' + this.rows.length + ' 项' + (this.partial ? ' · 主机仅返回部分记录' : ''))
        .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
    }
    ForEach(this.matches().slice(0, this.count), (row: ToolRow, index: number) => {
      Column({ space: 6 }) {
        Text(row.name).fontColor(palette(this.paletteId).ink).fontWeight(600).fontSize(FONT.title).width('100%')
        Text(row.tag + (row.model ? ' · 模型调用 ' + row.model : '')).fontColor(palette(this.paletteId).accentText)
          .fontSize(FONT.meta).width('100%')
        if (row.summary) {
          Text(row.summary).fontColor(palette(this.paletteId).muted).fontSize(FONT.body).maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
        }
      }.id('tool_row_' + index).padding(14).width('100%').borderRadius(16).backgroundColor(palette(this.paletteId).surface)
      .onClick(() => { void this.inspect(row); })
    }, (row: ToolRow) => row.id)
    if (this.matches().length > this.count) {
      UiChip({ label: '显示更多', viewId: 'host_next', onTap: () => { this.count += 24; } })
    }
  }

  @Builder
  private details() {
    if (this.selected) {
      Text(this.selected.name).fontColor(palette(this.paletteId).ink).fontSize(FONT.title).fontWeight(600).width('100%')
      Text(this.selected.tag).fontColor(palette(this.paletteId).accentText).fontSize(FONT.meta).width('100%')
      if (this.selected.sessionId) {
        UiChip({ label: this.view === 'teams' ? '打开队长会话' : '打开执行会话', viewId: 'tool_session',
          isEnabled: !this.busy, onTap: () => { void this.openLinked(this.selected?.sessionId ?? ''); } })
      }
      if (this.selected.sessionId && this.selected.members?.length) {
        UiGroupHead({ title: '成员会话', viewId: 'team_members' })
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(this.selected.members, (link: ToolLink, index: number) => {
            UiChip({ label: link.label, literal: true, viewId: 'member_session_' + index, isEnabled: !this.busy,
              onTap: () => { void this.openLinked(this.selected?.sessionId ?? '', link.id); } }).margin(4)
          }, (link: ToolLink) => link.id)
        }.width('100%')
      }
      if (this.selected.executions?.length) {
        UiGroupHead({ title: '历史执行', viewId: 'task_executions' })
        ForEach(this.selected.executions, (link: ToolLink, index: number) => {
          UiChip({ label: link.label, literal: true, viewId: 'task_session_' + index, isEnabled: !this.busy,
            onTap: () => { void this.openLinked(link.id); } })
        }, (link: ToolLink) => link.id)
      }
      if (this.selected.summary) {
        Text(this.selected.summary).fontColor(palette(this.paletteId).ink).fontSize(FONT.body).width('100%')
      }
      Text(this.selected.detail).fontColor(palette(this.paletteId).ink).fontSize(FONT.body)
        .copyOption(CopyOptions.InApp).width('100%')
      if (this.view === 'skills') {
        UiGroupHead({ title: '技能正文', viewId: 'host_skill_source' })
        if (this.document) {
          TextInput({ text: this.documentQuery, placeholder: uiLabel('在正文中查找', this.uiLanguage) }).maxLength(100).id('skill_find')
            .cancelButton({ style: CancelButtonStyle.INPUT }).onChange((value: string) => {
              this.documentQuery = value;
              this.hits = skillMatches(this.document, value);
            })
          if (this.documentQuery.trim()) {
            Text(this.uiLanguage === 'en' ? (this.hits.length > 100 ? 'First 100 matching lines' :
              'Matching lines · ' + this.hits.length) : this.hits.length > 100 ? '仅显示前 100 行匹配结果' : '匹配 ' + this.hits.length + ' 行')
              .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
            ForEach(this.hits.slice(0, 100), (hit: SkillMatch) => {
              Text('L' + hit.line + '   ' + hit.excerpt).fontSize(FONT.body).fontColor(palette(this.paletteId).ink)
                .copyOption(CopyOptions.InApp).width('100%')
            }, (hit: SkillMatch) => hit.line + '/' + hit.excerpt)
          } else {
            Text(this.document).fontSize(FONT.body).fontColor(palette(this.paletteId).ink).copyOption(CopyOptions.InApp)
              .width('100%').id('skill_source_text')
          }
        } else if (!this.busy) {
          UiChip({ label: '重试读取', viewId: 'host_retry', onTap: () => { if (this.selected) void this.inspect(this.selected); } })
        }
      }
    }
  }

  private lineKey(line: ExtensionLine, index: number): string {
    const field = line.control;
    if (field && (field.kind === 'Input' || field.kind === 'TextArea' || field.kind === 'Slider')) {
      return JSON.stringify([index, line.ordinal, field.kind, field.path, field.disabled, line.name,
        this.editVersion, field.min, field.max, field.maxLength, field.placeholder]);
    }
    return JSON.stringify([index, line.ordinal, line.name, line.value, line.disabled, line.command?.kind, field, line.plot, line.resource]);
  }

  @Builder
  private formField(field: ExtensionField, index: number, name: string) {
    Column({ space: 8 }) {
      if (name) {
        Text(name).width('100%').fontSize(FONT.body).fontWeight(500).fontColor(palette(this.paletteId).ink)
      }
      if (field.kind === 'Switch') {
        Toggle({ type: ToggleType.Switch, isOn: field.value === true }).id('ext_switch_' + index)
          .selectedColor(palette(this.paletteId).accentText)
          .onChange(value => this.changeField(index, field.path, value))
      } else if (field.kind === 'Select') {
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(field.options, (option: ExtensionChoice, at: number) => {
            UiChip({ label: option.label, literal: true, current: option.value === field.value,
              viewId: 'ext_choice_' + index + '_' + at,
              onTap: () => this.changeField(index, field.path, option.value) }).margin({ right: 6, bottom: 6 })
          }, (option: ExtensionChoice, at: number) => at + '_' + option.label)
        }.width('100%')
      } else if (field.kind === 'Slider') {
        Slider({ value: Number(field.value), min: field.min, max: field.max, step: field.step })
          .showTips(true).id('ext_slider_' + index).width('100%')
          .onChange((value: number, mode: SliderChangeMode) => {
            if (mode === SliderChangeMode.End || mode === SliderChangeMode.Click) this.changeField(index, field.path, value);
          })
      } else if (field.kind === 'TextArea') {
        TextArea({ text: String(field.value), placeholder: field.placeholder }).maxLength(field.maxLength)
          .height(110).width('100%').id('ext_area_' + index)
          .fontColor(palette(this.paletteId).ink).backgroundColor(palette(this.paletteId).canvas)
          .onChange(value => this.changeField(index, field.path, value))
      } else {
        TextInput({ text: String(field.value), placeholder: field.placeholder }).maxLength(field.maxLength)
          .height(44).width('100%').id('ext_input_' + index)
          .fontColor(palette(this.paletteId).ink).backgroundColor(palette(this.paletteId).canvas)
          .onChange(value => this.changeField(index, field.path, value))
      }
    }.width('100%').padding(14).borderRadius(16).backgroundColor(palette(this.paletteId).surface)
      .alignItems(HorizontalAlign.Start).enabled(!field.disabled).opacity(field.disabled ? 0.6 : 1)
  }

  @Builder
  private reviewCommand(line: ExtensionLine) {
    Column({ space: 12 }) {
      Text(uiLabel(line.command?.kind === 'write' ? '确认写入主机' : '确认发送查询参数', this.uiLanguage))
        .width('100%').fontColor(line.command?.kind === 'write' ? palette(this.paletteId).error :
          palette(this.paletteId).accentText).fontSize(FONT.title).fontWeight(600)
      Text(this.extension?.id + '  /  ' + line.command?.method).width('100%').fontSize(FONT.meta)
        .fontColor(palette(this.paletteId).muted)
      Text(line.name).width('100%').fontSize(FONT.body).fontColor(palette(this.paletteId).ink)
      Text(JSON.stringify(line.command?.params ?? {}, null, 2)).width('100%').padding(10).borderRadius(10)
        .backgroundColor(palette(this.paletteId).canvas).fontColor(palette(this.paletteId).ink)
        .fontSize(FONT.meta).id('ext_review_args')
      Row({ space: 12 }) {
        UiChip({ label: '取消', viewId: 'ext_cancel', onTap: () => this.cancelReview() })
        UiChip({ label: line.command?.kind === 'write' ? '确认写入' : '确认查询', current: true,
          viewId: 'ext_accept', onTap: () => {
            if (this.extension && this.reviewIndex >= 0) void this.readExtension(this.extension, this.reviewIndex);
          } })
      }
    }.width('100%').padding(16).borderRadius(16).backgroundColor(palette(this.paletteId).surface)
      .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private trendCard(trend: MonitorTrend, name: string, index: number) {
    Column({ space: 4 }) {
      ExtensionGraphic({ title: name + '   ' + trend.value + '%', plot: trend.plot, index: index })
      Row() {
        Text(uiLabel('平均', this.uiLanguage) + ' ' + trend.average + '%').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
        Blank()
        Text(uiLabel('峰值', this.uiLanguage) + ' ' + trend.peak + '%').fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
      }.width('100%').padding({ left: 14, right: 14, bottom: 12 })
    }.width('100%').backgroundColor(palette(this.paletteId).surface).borderRadius(16)
  }

  @Builder
  private monitorPanel() {
    Row({ space: 8 }) {
      Text(uiLabel(this.stale || (!!this.pendingId && !this.busy) ? '等待核对' :
        this.paused ? '已暂停' : '每 3 秒采样', this.uiLanguage)).layoutWeight(1)
        .fontSize(FONT.body).fontColor(palette(this.paletteId).accentText)
      UiChip({ label: this.paused ? '继续采样' : '暂停采样', viewId: 'ext_monitor_toggle',
        isEnabled: !this.stale && (!this.pendingId || this.busy), onTap: () => {
          this.paused = !this.paused;
          this.scheduleWatch();
        } })
    }.width('100%')
    ForEach(this.samples.slice(-1), (row: MonitorPoint) => {
      Column({ space: 10 }) {
        this.trendCard(monitorTrend(this.samples, false), 'CPU', 0)
        this.trendCard(monitorTrend(this.samples, true), uiLabel('内存', this.uiLanguage), 1)
        Text(uiLabel('最近采样', this.uiLanguage) + ' ' + new Date(row.at).toLocaleTimeString() + ' · ' +
          uiLabel(this.samples.length === 1 ? '正在积累趋势数据' : '最近 60 秒', this.uiLanguage) + ' · 0–100%')
          .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
      }.width('100%')
    }, (row: MonitorPoint) => row.pageId + '_' + row.revision + '_' + row.at)
  }

  @Builder
  private extensionContent() {
    if (this.pendingId && !this.busy) {
      Text(this.pendingId).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
      UiChip({ label: '查询结果', viewId: 'ext_status', current: true, onTap: () => {
        if (this.extension) void this.readExtension(this.extension, -1, true);
      } })
      if (this.leavePending) {
        Text(uiLabel('离开后可能无法查询此次操作，请先核对主机。', this.uiLanguage))
          .fontColor(palette(this.paletteId).error).fontSize(FONT.body)
        UiChip({ label: '仍然离开', viewId: 'ext_leave', onTap: () => { this.pendingId = ''; this.back(); } })
      }
    }
    if (this.snapshot && this.reviewIndex >= 0) {
      this.reviewCommand(this.snapshot.lines[this.reviewIndex])
    } else if (this.samples.length) {
      this.monitorPanel()
    } else if (this.snapshot) {
      if (this.snapshot.skipped || !this.snapshot.lines.length) {
        Text(uiLabel('部分控件或参数暂不可用。', this.uiLanguage))
          .fontColor(palette(this.paletteId).muted).fontSize(FONT.meta).width('100%')
      }
      Column({ space: 12 }) {
        ForEach(this.snapshot.lines, (line: ExtensionLine, index: number) => {
          if (line.plot) {
            ExtensionGraphic({ plot: line.plot, index: index, title: line.name })
          } else if (line.resource) {
            UiChip({ label: this.artworkIndex === index ? uiLabel('收起', this.uiLanguage) :
              uiLabel('查看图片', this.uiLanguage) + (line.name ? ' · ' + line.name : ''), literal: true,
              viewId: 'ext_image_' + index, onTap: () => { void this.showArtwork(index); } })
            if (this.artwork && this.artworkIndex === index) {
              Image(this.artwork).width('100%').height(184).objectFit(ImageFit.Contain).draggable(false)
                .borderRadius(12).accessibilityText(line.name).id('ext_image_preview')
            }
          } else if (line.control) {
            this.formField(line.control, index, line.name)
          } else if (line.command) {
            UiChip({ label: line.name + (line.command.kind === 'write' ? uiLabel(' · 写入', this.uiLanguage) :
              line.command.kind === 'read' ? uiLabel(' · 只读', this.uiLanguage) : ''), literal: true,
              current: line.command.kind === 'write', isEnabled: !line.disabled,
              viewId: 'ext_action_' + index, onTap: () => this.selectAction(index) })
          } else {
            Column({ space: 4 }) {
              if (line.name) {
                Text(line.name).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
              }
              if (line.value) {
                Text(line.disabled ? uiLabel(line.value, this.uiLanguage) : line.value).fontSize(FONT.body)
                  .fontColor(palette(this.paletteId).ink).width('100%')
              }
            }.width('100%').padding(14).borderRadius(16).backgroundColor(palette(this.paletteId).surface)
          }
        }, (line: ExtensionLine, index: number) => this.lineKey(line, index))
      }.width('100%').alignItems(HorizontalAlign.Start).enabled(!this.locked())
    }
  }

  @Builder
  private custom() {
    if (this.extension) {
      Text(this.samples.length ? uiLabel('主机监控', this.uiLanguage) : (this.snapshot?.title || this.extension.name)).fontColor(palette(this.paletteId).ink)
        .fontSize(FONT.title).fontWeight(600).width('100%')
      this.extensionContent()
    } else {
      Text(uiLabel('表单在当前页面编辑。向主机写入前，会请你核对方法和参数。', this.uiLanguage))
        .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).width('100%')
      if (!this.extensions.length && !this.busy && !this.note) {
        Text(uiLabel('暂无自定义页面。', this.uiLanguage)).fontSize(FONT.body).fontColor(palette(this.paletteId).ink)
      }
      ForEach(this.extensions, (info: ExtensionInfo, index: number) => {
        UiGroup({ viewId: 'ext_card_' + index }) {
          UiRow({ controlId: 'tool_extension_' + index, literal: true, title: info.name, description: info.reason || info.description || info.id,
            isEnabled: !info.reason && !this.busy, onTap: () => { void this.readExtension(info); } })
        }
      }, (info: ExtensionInfo) => info.id)
    }
  }

  build() {
    Column({ space: 8 }) {
      Row({ space: 6 }) {
        UiIconButton({ label: '←', viewId: 'tool_back', iconImage: customIcon(this.paletteId, 'back'), onTap: () => this.back() })
        Column() {
          UiPageHead({ title: toolTitle(this.view), subtitle: this.busy && !this.samples.length ? '正在读取…' : '当前主机', viewId: 'tools' }) {
            if (this.view !== 'home' && this.view !== 'service' &&
              this.view !== 'doctor' && !this.selected) {
              UiChip({ label: '刷新', viewId: 'tool_refresh', isEnabled: !this.busy && !this.pendingId && this.reviewIndex < 0, onTap: () => {
                if (this.samples.length && !this.stale) this.sample();
                else if (this.extension) void this.readExtension(this.extension);
                else void this.reload();
              } })
            }
          }
        }.layoutWeight(1)
      }.width('100%')
      Scroll(this.scroll) {
        Column({ space: 12 }) {
          if (this.note) {
            Text(uiLabel(this.note, this.uiLanguage)).fontSize(FONT.body).fontColor(palette(this.paletteId).accentText).width('100%')
          }
          if (this.view === 'home') {
            this.home()
          } else if (this.view === 'doctor' && this.owner) {
            DoctorPanel({ owner: this.owner, connection: this.connection, isCurrent: this.isCurrent, onOpen: this.onOpen })
          } else if (this.view === 'service') {
            ServiceControlPanel({ connection: this.connection, isCurrent: this.isCurrent })
          } else if (this.view === 'extensions') {
            this.custom()
          } else if (this.selected) {
            this.details()
          } else {
            this.catalog()
          }
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ bottom: 24 })
      }.width('100%').layoutWeight(1).align(Alignment.Top)
    }.width('100%').height('100%').padding(16).backgroundColor(palette(this.paletteId).canvas)
  }
}
