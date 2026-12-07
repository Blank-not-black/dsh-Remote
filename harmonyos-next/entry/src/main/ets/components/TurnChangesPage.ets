import { Connection } from '../services/ConnectionStore';
import { Gateway, GatewayError } from '../services/Gateway';
import { ChangeDiff, ChangeFile, ChangeLine, ChangeSummary, TurnChange, changeFileStatus } from '../services/TurnChanges';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { UiChip, UiIconButton, UiPageHead } from './UiKit';

@Component
export struct TurnChangesPage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  connection: Connection = { address: '', token: '' };
  sessionId: string = '';
  @Prop @Watch('receiveChanges') changes: TurnChange[] = [];
  @Prop @Watch('back') backSignal: number = 0;
  initialTurn: number = 0;
  onExit: () => void = () => {};
  @State private selected?: TurnChange = undefined;
  @State private summary?: ChangeSummary = undefined;
  @State private file?: ChangeFile = undefined;
  @State private diff?: ChangeDiff = undefined;
  @State private waiting: boolean = false;
  @State private problem: string = '';
  private reader?: Gateway;
  private generation: number = 0;
  private mounted: boolean = false;

  aboutToAppear(): void {
    this.mounted = true;
    const initial = this.changes.find(item => item.turn === this.initialTurn);
    if (initial) void this.loadSummary(initial);
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.cancelRead();
  }

  private cancelRead(): void {
    this.generation++;
    this.reader?.close();
    this.reader = undefined;
    this.waiting = false;
  }

  private current(generation: number): boolean {
    return this.mounted && generation === this.generation;
  }

  private receiveChanges(): void {
    const open = this.selected;
    if (!this.mounted || !open) return;
    const latest = this.changes.find(item => item.turn === open.turn);
    if (latest && latest.seq > open.seq) void this.loadSummary(latest);
  }

  private back(): void {
    this.cancelRead();
    this.problem = '';
    if (this.file) {
      this.diff = undefined;
      this.file = undefined;
    } else if (this.selected) {
      this.summary = undefined;
      this.selected = undefined;
    } else {
      this.onExit();
    }
  }

  private explain(error: Object): string {
    if (!(error instanceof GatewayError)) return '无法读取主机改动，请重试。';
    if (error.status === 404 || error.status === 410) return '主机已无法提供此改动快照。';
    if (error.status === 401 || error.status === 403) return '当前设备无权读取此改动。';
    if (error.status === 413) return '主机返回的改动内容过大。';
    return error.message;
  }

  private async loadSummary(change: TurnChange): Promise<void> {
    this.cancelRead();
    const generation = this.generation;
    const reader = new Gateway(this.connection);
    this.reader = reader;
    this.selected = change;
    this.summary = undefined;
    this.file = undefined;
    this.diff = undefined;
    this.problem = '';
    this.waiting = true;
    try {
      const summary = await reader.turnChanges(this.sessionId, change);
      if (this.current(generation)) this.summary = summary;
    } catch (error) {
      if (this.current(generation)) this.problem = this.explain(error as Error);
    } finally {
      reader.close();
      if (this.current(generation)) {
        this.waiting = false;
        this.reader = undefined;
      }
    }
  }

  private async loadFile(file: ChangeFile): Promise<void> {
    const change = this.selected;
    if (!change) return;
    this.cancelRead();
    const generation = this.generation;
    this.file = file;
    this.diff = undefined;
    this.problem = '';
    if (file.binary || file.oversized) return;
    const reader = new Gateway(this.connection);
    this.reader = reader;
    this.waiting = true;
    try {
      const diff = await reader.turnDiff(this.sessionId, change, file);
      if (this.current(generation)) this.diff = diff;
    } catch (error) {
      if (this.current(generation)) this.problem = this.explain(error as Error);
    } finally {
      reader.close();
      if (this.current(generation)) {
        this.waiting = false;
        this.reader = undefined;
      }
    }
  }

  private refresh(): void {
    if (this.file) void this.loadFile(this.file);
    else if (this.selected) void this.loadSummary(this.selected);
  }

  private fileLabel(): string {
    if (this.file?.binary) return '二进制文件';
    if (this.file?.oversized) return '文件过大';
    return this.diff ? changeFileStatus(this.diff.kind) : '';
  }

  private rowBackground(row: ChangeLine): ResourceColor {
    switch (row.kind) {
      case 'add': return $r('app.color.diff_add');
      case 'remove': return $r('app.color.diff_remove');
      case 'hunk': return palette(this.paletteId).bubble;
      default: return palette(this.paletteId).surface;
    }
  }

  @Builder
  private catalog() {
    List({ space: 8 }) {
      ForEach(this.changes, (item: TurnChange) => {
        ListItem() {
          Button('第 ' + item.turn + ' 回合').id('change_turn_' + item.turn).type(ButtonType.Normal)
            .width('100%').fontColor(palette(this.paletteId).ink).backgroundColor(palette(this.paletteId).surface)
            .onClick(() => { void this.loadSummary(item); })
        }
      }, (item: TurnChange): string => String(item.seq))
    }.width('100%').layoutWeight(1)
  }

  @Builder
  private files() {
    if (this.summary) {
      Text(this.summary.total + ' 个文件 · +' + this.summary.added + ' / −' + this.summary.deleted)
        .id('change_totals').fontSize(16).fontColor(palette(this.paletteId).ink)
      if (this.summary.total > this.summary.files.length) {
        Text('此处显示 ' + this.summary.files.length + ' 个文件。').fontSize(14).fontColor(palette(this.paletteId).muted)
      } else if (!this.summary.total) {
        Text('主机快照中没有改动。').fontSize(15).fontColor(palette(this.paletteId).muted)
      }
      List({ space: 8 }) {
        ForEach(this.summary.files, (file: ChangeFile) => {
          ListItem() {
            Button({ type: ButtonType.Normal, stateEffect: true }) {
              Column({ space: 4 }) {
                Text(file.label).fontSize(16).fontColor(palette(this.paletteId).ink).width('100%')
                  .maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis }).wordBreak(WordBreak.BREAK_ALL)
                Text(file.binary ? '二进制文件' : file.oversized ? '文件过大' : '+' + file.added + ' / −' + file.deleted)
                  .fontSize(14).fontColor(palette(this.paletteId).muted)
              }.width('100%').alignItems(HorizontalAlign.Start).padding(12)
            }.id('change_file_' + file.index).width('100%').backgroundColor(palette(this.paletteId).surface).borderRadius(palette(this.paletteId).radius).border({ width: 1, color: palette(this.paletteId).line })
              .onClick(() => { void this.loadFile(file); })
          }
        }, (file: ChangeFile): string => String(file.index) + ':' + file.path)
      }.width('100%').layoutWeight(1)
    }
  }

  @Builder
  private comparison() {
    Text(this.file?.label ?? '').fontSize(15).fontWeight(600).fontColor(palette(this.paletteId).ink)
      .width('100%').wordBreak(WordBreak.BREAK_ALL).maxLines(4).textOverflow({ overflow: TextOverflow.Ellipsis })
      .copyOption(CopyOptions.LocalDevice)
    if (this.fileLabel()) {
      Text(this.fileLabel()).id('change_file_kind').fontSize(14).fontColor(palette(this.paletteId).muted)
    }
    if (this.diff?.coarse) {
      Text('主机以整文件替换的方式显示对比。').fontSize(14).fontColor(palette(this.paletteId).muted)
    }
    if (this.diff?.limited) {
      Text('对比内容较长，此处只展示部分行或字符。').id('change_diff_limited')
        .fontSize(14).fontColor(palette(this.paletteId).muted)
    }
    if (this.diff && this.diff.kind !== 'binary' && this.diff.kind !== 'oversized' && !this.diff.rows.length) {
      Text('主机未返回文本行差异。').fontSize(14).fontColor(palette(this.paletteId).muted)
    }
    if (this.diff?.rows?.length) {
      List({ space: 1 }) {
        ForEach(this.diff?.rows ?? [], (row: ChangeLine, index: number) => {
          ListItem() {
            Row({ space: 8 }) {
              if (row.kind !== 'hunk') {
                Text(row.oldNo === undefined ? '' : String(row.oldNo)).width(42).textAlign(TextAlign.End)
                  .fontSize(12).fontColor(palette(this.paletteId).muted).fontFamily('monospace')
                  .accessibilityText(row.oldNo === undefined ? '' : '旧行号 ' + row.oldNo)
                Text(row.newNo === undefined ? '' : String(row.newNo)).width(42).textAlign(TextAlign.End)
                  .fontSize(12).fontColor(palette(this.paletteId).muted).fontFamily('monospace')
                  .accessibilityText(row.newNo === undefined ? '' : '新行号 ' + row.newNo)
              }
              Text(row.text).id('change_line_' + index).fontFamily('monospace').fontSize(14)
                .layoutWeight(1).fontColor(palette(this.paletteId).ink).wordBreak(WordBreak.BREAK_ALL)
                .copyOption(CopyOptions.LocalDevice)
            }.width('100%').padding({ left: 6, right: 8, top: 5, bottom: 5 })
              .backgroundColor(this.rowBackground(row)).alignItems(VerticalAlign.Top)
          }
        }, (_: ChangeLine, index: number): string => String(index))
      }.id('change_diff_rows').width('100%').layoutWeight(1)
    }
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 10 }) {
        UiIconButton({ label: '←', viewId: 'turn_changes_back_icon', onTap: () => this.back() })
          .id('turn_changes_back')
        Column() {
          UiPageHead({ title: this.selected ? '第 ' + this.selected.turn + ' 回合' : '回合改动',
            subtitle: '查看本回合改动的文件与 diff', viewId: 'turn_changes' }) {
            if (this.selected && !this.file?.binary && !this.file?.oversized) {
              UiChip({ label: '刷新', viewId: 'turn_changes_refresh', isEnabled: !this.waiting,
                onTap: () => this.refresh() }).id('refresh_turn_changes')
            }
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').alignItems(VerticalAlign.Center)
      if (this.waiting || this.problem) {
        Text(this.waiting ? '正在读取主机快照…' : this.problem).id('turn_changes_status')
          .fontSize(15).fontColor(this.problem ? palette(this.paletteId).error : palette(this.paletteId).muted)
      }
      if (this.file) {
        this.comparison()
      } else if (this.selected) {
        this.files()
      } else {
        this.catalog()
      }
    }.id('turn_changes').padding(18).width('100%').height('100%').constraintSize({ maxWidth: 900 })
      .alignItems(HorizontalAlign.Start)
  }
}
