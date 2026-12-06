import { ComposerReference, ReferenceCatalog } from '../services/ComposerReferences';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { UiChip } from './UiKit';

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
        Text('插入引用').fontWeight(600).fontColor(palette(this.paletteId).ink).layoutWeight(1)
        if (this.files.phase === 'unavailable' || this.sessions.phase === 'unavailable') {
          UiChip({ label: '重试', viewId: 'references_retry', onTap: () => this.onRetry() }).id('retry_references')
        }
        UiChip({ label: '关闭', viewId: 'references_close', onTap: () => this.onClose() }).id('close_references')
      }.width('100%')
      Row({ space: 6 }) {
        UiChip({ label: '文件和目录', viewId: 'references_tab_files', current: !this.showSessions,
          onTap: () => this.showSessions = false }).id('reference_tab_files')
          .accessibilitySelected(!this.showSessions).layoutWeight(1)
        UiChip({ label: '会话', viewId: 'references_tab_sessions', current: this.showSessions,
          onTap: () => this.showSessions = true }).id('reference_tab_sessions')
          .accessibilitySelected(this.showSessions).layoutWeight(1)
      }.width('100%')
      Scroll() {
        this.catalog()
      }.width('100%').constraintSize({ maxHeight: 192 })
    }.id('reference_suggestions').width('100%').padding(8).borderRadius(12)
      .backgroundColor(palette(this.paletteId).surface).alignItems(HorizontalAlign.Start)
  }
}
