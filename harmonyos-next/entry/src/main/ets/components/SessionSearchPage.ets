import { Connection } from '../services/ConnectionStore';
import { Gateway, GatewayError } from '../services/Gateway';
import { CatalogWorkspace, catalogWorkspace } from '../services/SessionCatalog';
import { SEARCH_QUERY_LIMIT, SearchCatalogEntry, SearchMemory, SearchRecord, SearchResult, UNGROUPED_SEARCH,
  mergeSearch, searchFailure, searchQueryError } from '../services/SessionSearch';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { UiChip, UiGroupHead, UiIconButton, UiPageHead, UiPrimaryButton, SkinSelectStyle } from './UiKit';

interface WorkspaceChoice {
  key: string;
  label: string;
}

@Component
export struct SessionSearchPage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  connection?: Connection;
  @Link memory: SearchMemory;
  @Prop catalog: SearchCatalogEntry[] = [];
  @Prop workspaces: CatalogWorkspace[] = [];
  @Prop archivedIds: string[] = [];
  onExit: () => void = () => {};
  onOpen: (result: SearchResult) => Promise<boolean> = async () => false;
  @State private draft: string = '';
  @State private workspace: string = '';
  @State private includeArchived: boolean = false;
  @State private record?: SearchRecord = undefined;
  @State private loading: boolean = false;
  @State private opening: boolean = false;
  @State private feedback: string = '';
  private reader?: Gateway;
  private disposed: boolean = false;

  aboutToAppear(): void {
    this.disposed = false;
    this.draft = this.memory.draft;
    this.workspace = this.memory.workspace;
    this.includeArchived = this.memory.includeArchived;
    this.record = this.memory.record;
  }

  aboutToDisappear(): void {
    this.disposed = true;
    this.stopRead();
  }

  private stopRead(): void {
    const reader = this.reader;
    this.reader = undefined;
    reader?.close();
  }

  private remember(): void {
    this.memory = { draft: this.draft, workspace: this.workspace, includeArchived: this.includeArchived,
      record: this.record };
  }

  private change(value: string): void {
    if (value === this.draft) return;
    this.draft = value;
    this.stopRead();
    this.loading = false;
    this.feedback = '';
    if (this.record?.query !== value.trim()) this.record = undefined;
    this.remember();
  }

  private async search(): Promise<void> {
    const connection = this.connection;
    if (!connection || this.opening) return;
    const validation = searchQueryError(this.draft);
    if (validation) {
      this.feedback = validation;
      return;
    }
    const query = this.draft.trim();
    this.stopRead();
    this.record = undefined;
    this.feedback = '';
    this.loading = true;
    this.remember();
    const reader = new Gateway(connection);
    this.reader = reader;
    try {
      const reply = await reader.searchSessions(query);
      if (this.reader === reader) this.record = { query: query, status: 'ready', reply: reply };
    } catch (error) {
      if (this.reader === reader) {
        this.record = error instanceof GatewayError ? searchFailure(query, error.code, error.status, error.detail) :
          searchFailure(query);
      }
    } finally {
      if (this.reader === reader) {
        this.stopRead();
        this.loading = false;
        this.remember();
      }
    }
  }

  private choices(): WorkspaceChoice[] {
    const choices: WorkspaceChoice[] = [{ key: '', label: '全部工作区' }];
    this.workspaces.forEach(workspace => {
      choices.push({ key: 'workspace:' + workspace.workspaceId,
        label: workspace.title?.trim() || workspace.path || '未命名工作区' });
    });
    choices.push({ key: UNGROUPED_SEARCH, label: '未分组' });
    return choices;
  }

  private selected(): number {
    return Math.max(0, this.choices().findIndex(choice => choice.key === this.workspace));
  }

  private results(): SearchResult[] {
    if (!this.record) return [];
    const selected = this.choices()[this.selected()]?.key ?? '';
    return mergeSearch(this.record, this.catalog, this.archivedIds,
      { workspace: selected, includeArchived: this.includeArchived }, catalogWorkspace(this.workspaces));
  }

  private label(result: SearchResult): string {
    const labels: string[] = [];
    if (result.contentHit) labels.push('正文命中');
    if (result.titleHit) labels.push('标题匹配');
    if (result.idHit) labels.push('会话 ID 匹配');
    if (result.archived) labels.push('已归档');
    if (result.workspaceName) labels.push(result.workspaceName);
    return labels.join(' · ');
  }

  private async open(result: SearchResult): Promise<void> {
    if (this.loading || this.opening) return;
    this.opening = true;
    this.feedback = '';
    this.remember();
    try {
      if (!(await this.onOpen(result)) && !this.disposed) this.feedback = '暂时无法打开此会话。';
    } catch {
      if (!this.disposed) this.feedback = '暂时无法打开此会话。';
    } finally {
      if (!this.disposed) this.opening = false;
    }
  }

  // 搜索结果行：一个分组容器里的分隔行（不逐行画卡片）。
  @Builder
  private resultRow(result: SearchResult, index: number) {
    Column({ space: 5 }) {
      Row({ space: 8 }) {
        Text(result.title).fontColor(palette(this.paletteId).ink).fontSize(15).fontWeight(600)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        Text('›').fontSize(19).fontColor(palette(this.paletteId).muted)
      }.width('100%').alignItems(VerticalAlign.Center)
      Text(this.label(result)).fontColor(palette(this.paletteId).muted).fontSize(12).maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
      if (result.snippet) {
        Text(result.snippet).fontColor(palette(this.paletteId).ink).fontSize(13)
          .maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
      }
    }.id('search_result_' + result.sessionId).width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: 14, right: 14, top: 12, bottom: 12 })
      .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
      .opacity(this.opening || this.loading ? 0.6 : 1)
      .clickEffect({ level: ClickEffectLevel.LIGHT })
      .onClick(() => { void this.open(result); })
  }

  @Builder
  private header() {
    Row({ space: 10 }) {
      UiIconButton({ label: '←', viewId: 'session_search_back', onTap: () => this.onExit() })
        .id('close_session_search')
      Column() {
        UiPageHead({ title: '搜索会话', subtitle: '标题、会话 ID 或正文关键词', viewId: 'session_search' })
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.width('100%').alignItems(VerticalAlign.Center)
  }

  build() {
    Column({ space: 10 }) {
      this.header()
      Row({ space: 8 }) {
        TextInput({ text: this.draft, placeholder: '标题、会话 ID 或正文关键词' }).id('session_search_query')
          .height(44).maxLength(SEARCH_QUERY_LIMIT).layoutWeight(1).enterKeyType(EnterKeyType.Search)
          .fontSize(15).fontColor(palette(this.paletteId).ink).placeholderColor(palette(this.paletteId).muted)
          .padding({ left: 14, right: 14 })
          .borderRadius(12).backgroundColor(palette(this.paletteId).surface)
          .border({ width: 1, color: palette(this.paletteId).line })
          .enabled(!this.opening).onChange(value => this.change(value)).onSubmit(() => { void this.search(); })
        UiPrimaryButton({ label: this.loading ? '搜索中…' : '搜索', viewId: 'session_search_submit',
          isEnabled: !!this.draft.trim() && !this.loading && !this.opening,
          onTap: () => { void this.search(); } }).id('submit_session_search')
      }.width('100%').alignItems(VerticalAlign.Center)
      Row({ space: 8 }) {
        if (this.workspaces.length) {
          Select(this.choices().map((choice): SelectOption => ({ value: choice.label })))
            .attributeModifier(new SkinSelectStyle(this.paletteId))
            .id('filter_search_workspace').selected(this.selected()).value(this.choices()[this.selected()].label)
            .height(44).borderRadius(12)
            .border({ width: 1, color: palette(this.paletteId).line })
            .layoutWeight(1).enabled(!this.opening).onSelect(index => {
              this.workspace = this.choices()[index]?.key ?? '';
              this.remember();
            })
        }
        UiChip({ label: this.includeArchived ? '含归档 ✓' : '包含归档', viewId: 'session_search_archived',
          current: this.includeArchived, isEnabled: !this.opening,
          onTap: () => {
            this.includeArchived = !this.includeArchived;
            this.remember();
          } }).id('filter_search_archived').accessibilitySelected(this.includeArchived)
      }.width('100%')
      if (this.loading || this.opening || this.feedback || this.record?.message) {
        Text(this.loading ? '正在搜索主机正文…' : this.opening ? '正在打开会话…' : this.feedback || this.record?.message)
          .id('session_search_status').fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
      }
      if (this.record?.status === 'unavailable' && this.results().length) {
        Text('本机已加载的标题和会话 ID 匹配').id('session_search_local').fontSize(12)
          .fontColor(palette(this.paletteId).muted)
      }
      if (this.record?.status === 'ready' && !this.results().length) {
        Text('当前筛选条件下没有匹配会话。').id('session_search_empty').fontSize(13)
          .fontColor(palette(this.paletteId).muted)
      }
      if (this.record?.reply?.hasMore) {
        Text('主机还有匹配结果，可缩小关键词范围。').id('session_search_more').fontSize(12)
          .fontColor(palette(this.paletteId).muted)
      }
      if (this.results().length) {
        UiGroupHead({ title: '搜索结果', viewId: 'session_search_results' })
        List() {
          ForEach(this.results(), (result: SearchResult, index: number) => {
            ListItem() { this.resultRow(result, index) }
          }, (result: SearchResult) => JSON.stringify(result))
        }.width('100%').layoutWeight(1)
          .borderRadius(16)
          .backgroundColor(palette(this.paletteId).surface)
          .border({ width: 1, color: palette(this.paletteId).line })
          .clip(true)
          .scrollBar(BarState.Off)
      }
    }.width('100%').height('100%').padding({ left: 16, right: 16, top: 12 })
      .alignItems(HorizontalAlign.Start).constraintSize({ maxWidth: 760 })
  }
}
