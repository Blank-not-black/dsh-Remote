import { ComposerReference, ReferenceCatalog } from '../services/ComposerReferences';
import { PALETTE_KEY, palette } from '../services/Appearance';

@Component
export struct ReferenceSuggestions {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop files: ReferenceCatalog = { phase: 'loading', rows: [] };
  @Prop sessions: ReferenceCatalog = { phase: 'loading', rows: [] };
  @State private showSessions: boolean = false;
  onSelect: (row: ComposerReference) => void = () => {};
  onClose: () => void = () => {};
  onRetry: () => void = () => {};

  private activeCatalog(): ReferenceCatalog {
    return this.showSessions ? this.sessions : this.files;
  }

  @Builder
  private catalog() {
    Column({ space: 4 }) {
      if (this.activeCatalog().phase === 'loading') {
        Text('正在查询…').fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
      } else if (this.activeCatalog().phase === 'unavailable') {
        Text('主机暂未提供候选').fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
      } else if (!this.activeCatalog().rows.length) {
        Text('没有匹配项').fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
      } else {
        ForEach(this.activeCatalog().rows, (row: ComposerReference, index: number) => {
          Button({ type: ButtonType.Normal }) {
            Column({ space: 2 }) {
              Text(row.label).fontSize(15).maxLines(2).wordBreak(WordBreak.BREAK_WORD)
                .textOverflow({ overflow: TextOverflow.Ellipsis }).fontColor(palette(this.paletteId).ink).width('100%')
              if (row.detail || row.kind === 'directory') {
                Text(row.detail || '目录').fontSize(12).fontColor(palette(this.paletteId).muted).maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
              }
            }.padding(6).width('100%').alignItems(HorizontalAlign.Start)
          }.id('reference_' + row.kind + '_' + index).borderRadius(8).width('100%')
            .onClick(() => this.onSelect(row))
        }, (row: ComposerReference): string => row.kind + ':' + row.value + ':' + row.label + ':' + row.detail)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  build() {
    Column({ space: 6 }) {
      Row({ space: 6 }) {
        Text('插入引用').fontSize(15).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink).layoutWeight(1)
        if (this.files.phase === 'unavailable' || this.sessions.phase === 'unavailable') {
          Button('重试').id('retry_references').type(ButtonType.Normal).height(32).fontSize(13).onClick(() => this.onRetry())
        }
        Button('关闭').id('close_references').type(ButtonType.Normal).height(32).fontSize(13).onClick(() => this.onClose())
      }.width('100%')
      Row({ space: 6 }) {
        Button('文件和目录').id('reference_tab_files').type(ButtonType.Normal).height(32).layoutWeight(1)
          .accessibilitySelected(!this.showSessions)
          .backgroundColor(this.showSessions ? palette(this.paletteId).surface : palette(this.paletteId).bubble)
          .fontColor(palette(this.paletteId).ink).onClick(() => this.showSessions = false)
        Button('会话').id('reference_tab_sessions').type(ButtonType.Normal).height(32).layoutWeight(1)
          .accessibilitySelected(this.showSessions)
          .backgroundColor(this.showSessions ? palette(this.paletteId).bubble : palette(this.paletteId).surface)
          .fontColor(palette(this.paletteId).ink).onClick(() => this.showSessions = true)
      }.width('100%')
      Scroll() {
        this.catalog()
      }.width('100%').constraintSize({ maxHeight: 192 })
    }.id('reference_suggestions').width('100%').padding(8).borderRadius(12)
      .backgroundColor(palette(this.paletteId).surface).alignItems(HorizontalAlign.Start)
  }
}
