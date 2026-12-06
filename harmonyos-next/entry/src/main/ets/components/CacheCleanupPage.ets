import { common } from '@kit.AbilityKit';
import { CacheCategoryUsage, CacheUsageSnapshot, cacheClearText, formatCacheSize } from '../services/CacheUsageFormat';
import type { CacheKind } from '../services/CacheUsageFormat';
import { CacheClearKind, CacheClearResult, clearAll, clearHistory, clearImages, clearTemp,
  scanCacheUsage } from '../services/CacheUsage';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { UiCard, UiChip, UiIconButton, UiPageHead, UiSectionHead } from './UiKit';

// 本地数据页：页头 + 合计卡 + 分类卡 + 清理行 + 确认面板（对齐 Web `.session-card` / `.setting-row` / `.sheet`）。
@Component
export struct CacheCleanupPage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  onExit: () => void = () => {};
  @State private snapshot?: CacheUsageSnapshot = undefined;
  @State private loading: boolean = false;
  @State private busy: boolean = false;
  @State private problem: string = '';
  @State private feedback: string = '';
  @State private confirming: string = '';
  private cacheDir: string = '';
  private filesDir: string = '';
  private generation: number = 0;
  private open: boolean = false;

  aboutToAppear(): void {
    this.open = true;
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      this.cacheDir = context.cacheDir;
      this.filesDir = context.filesDir;
    } catch (_error) {
      this.problem = '无法访问本机缓存目录。';
      return;
    }
    void this.refresh();
  }

  aboutToDisappear(): void {
    this.open = false;
    this.generation++;
  }

  private interactive(): boolean {
    return this.open && !this.loading && !this.busy;
  }

  private async refresh(): Promise<void> {
    if (!this.open || this.loading || this.busy) return;
    const id = ++this.generation;
    this.loading = true;
    this.problem = '';
    try {
      const snapshot = await scanCacheUsage(this.cacheDir, this.filesDir);
      if (id !== this.generation || !this.open) return;
      this.snapshot = snapshot;
      if (snapshot.problems.length) this.problem = snapshot.problems.join(' ');
    } catch (_error) {
      if (id === this.generation && this.open) this.problem = '无法读取本机缓存占用，请稍后重试。';
    } finally {
      if (id === this.generation) this.loading = false;
    }
  }

  private category(kind: CacheKind): CacheCategoryUsage | undefined {
    return this.snapshot?.categories.find((row: CacheCategoryUsage) => row.kind === kind);
  }

  private entriesOf(kind: CacheKind): number {
    return this.category(kind)?.entries ?? 0;
  }

  private async clear(kind: CacheClearKind): Promise<void> {
    if (!this.interactive()) return;
    this.busy = true;
    this.confirming = '';
    this.problem = '';
    this.feedback = '';
    try {
      let result: CacheClearResult;
      if (kind === 'images') result = await clearImages(this.cacheDir);
      else if (kind === 'history') result = await clearHistory(this.filesDir);
      else if (kind === 'temp') result = await clearTemp(this.cacheDir);
      else result = await clearAll(this.cacheDir, this.filesDir);
      if (!this.open) return;
      this.feedback = cacheClearText(result.entries, result.bytes);
      this.getUIContext().getPromptAction().showToast({ message: this.feedback });
    } catch (_error) {
      if (this.open) {
        this.problem = '清理未全部完成，请刷新核对本机缓存。';
      }
    } finally {
      this.busy = false;
      if (this.open) await this.refresh();
    }
  }

  private confirmClear(): void {
    const kind: CacheClearKind = this.confirming === 'images' ? 'images' :
      this.confirming === 'history' ? 'history' : this.confirming === 'temp' ? 'temp' : 'all';
    void this.clear(kind);
  }

  private confirmText(): string {
    if (this.confirming === 'images') return '确认清理图片缓存？';
    if (this.confirming === 'history') return '确认清理历史缓存？';
    if (this.confirming === 'temp') return '确认清理临时文件？';
    return '确认清理全部缓存？';
  }

  @Builder
  private header() {
    Row({ space: 10 }) {
      UiIconButton({ label: '←', viewId: 'cache_back', onTap: this.onExit }).id('cache_back')
      Column() {
        UiPageHead({ title: '本地数据', subtitle: '查看并清理本机缓存', viewId: 'cache' }) {
          UiChip({ label: '刷新', viewId: 'cache_refresh_icon', isEnabled: this.interactive(),
            onTap: () => { void this.refresh(); } }).id('cache_refresh')
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.width('100%').alignItems(VerticalAlign.Center)
  }

  @Builder
  private categoryRow(row: CacheCategoryUsage) {
    Row({ space: 10 }) {
      Column({ space: 3 }) {
        Text(row.label).fontSize(15).fontWeight(600).fontColor(palette(this.paletteId).ink)
        Text(row.entries + ' 项').fontSize(12).fontColor(palette(this.paletteId).muted)
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      Text(formatCacheSize(row.bytes)).fontSize(15).fontWeight(600).fontColor(palette(this.paletteId).ink)
      Text('›').fontSize(20).fontColor(palette(this.paletteId).muted)
    }.id('cache_row_' + row.kind).width('100%').alignItems(VerticalAlign.Center)
  }

  @Builder
  private clearRow(label: string, id: string, enabled: boolean, kind: string) {
    Row({ space: 10 }) {
      Text(label).fontSize(15).fontWeight(600).fontColor(palette(this.paletteId).ink).layoutWeight(1)
      Text('›').fontSize(20).fontColor(palette(this.paletteId).muted)
    }.id(id).width('100%').padding({ left: 13, right: 13, top: 13, bottom: 13 })
      .borderRadius(palette(this.paletteId).radius)
      .backgroundColor(palette(this.paletteId).surface)
      .border({ width: 1, color: palette(this.paletteId).line })
      .opacity(enabled ? 1 : 0.45)
      .enabled(enabled)
      .onClick(() => this.confirming = kind)
  }

  @Builder
  private confirmSheet() {
    Column({ space: 10 }) {
      Row().width(38).height(4).borderRadius(2).backgroundColor(palette(this.paletteId).panel2)
        .margin({ bottom: 2 })
      Text(this.confirmText()).fontSize(15).fontWeight(600).fontColor(palette(this.paletteId).ink).width('100%')
      Text('只删除本机缓存，不会移除已保存主机、连接凭据、偏好或当前草稿。')
        .fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
      Row({ space: 8 }) {
        UiChip({ label: '取消', viewId: 'cache_confirm_cancel', isEnabled: !this.busy,
          onTap: () => this.confirming = '' }).id('cache_confirm_cancel')
        Button('确认清理').id('cache_confirm_clear').type(ButtonType.Normal).height(44)
          .borderRadius(12).fontSize(15).fontWeight(600)
          .fontColor(palette(this.paletteId).onAccent).backgroundColor(palette(this.paletteId).error)
          .enabled(!this.busy).opacity(this.busy ? 0.45 : 1)
          .onClick(() => this.confirmClear())
      }.width('100%')
    }.id('cache_confirm').width('100%').alignItems(HorizontalAlign.Start)
      .padding({ left: 14, right: 14, top: 10, bottom: 14 })
      .borderRadius({ topLeft: 20, topRight: 20 })
      .backgroundColor(palette(this.paletteId).bg2)
      .border({ width: { top: 1 }, color: palette(this.paletteId).line })
      .shadow({ radius: 34, color: palette(this.paletteId).shadow, offsetY: -10, offsetX: 0 })
  }

  @Builder
  private totals() {
    if (this.snapshot) {
      UiCard({ viewId: 'cache_total' }) {
        Column({ space: 4 }) {
          Text('本机缓存合计').fontSize(11).fontColor(palette(this.paletteId).muted).width('100%')
          Text(formatCacheSize(this.snapshot.bytes)).id('cache_total_size').fontSize(30)
            .fontWeight(700).fontColor(palette(this.paletteId).accentText).width('100%')
          Text(this.snapshot.entries + ' 项').id('cache_total_entries').fontSize(12)
            .fontColor(palette(this.paletteId).muted).width('100%')
        }.width('100%').alignItems(HorizontalAlign.Start)
      }
      ForEach(this.snapshot.categories, (row: CacheCategoryUsage) => {
        UiCard({ viewId: 'cache_category_' + row.kind }) {
          this.categoryRow(row)
        }
      }, (row: CacheCategoryUsage) => row.kind)
    }
  }

  @Builder
  private actions() {
    if (this.snapshot) {
      Column({ space: 8 }) {
        UiSectionHead({ title: '清理', viewId: 'cache_actions' })
        this.clearRow('清理图片缓存', 'cache_clear_images', this.interactive() && this.entriesOf('images') > 0, 'images')
        if (this.category('history')) {
          this.clearRow('清理历史缓存', 'cache_clear_history',
            this.interactive() && this.entriesOf('history') > 0, 'history')
        }
        this.clearRow('清理临时文件', 'cache_clear_temp', this.interactive() && this.entriesOf('temp') > 0, 'temp')
        this.clearRow('清理全部缓存', 'cache_clear_all',
          this.interactive() && (this.snapshot?.entries ?? 0) > 0, 'all')
        Text('清理只删除本机缓存，保留已保存主机、连接凭据、偏好与当前草稿。进行中的下载或上传可能中断。')
          .fontSize(12).fontColor(palette(this.paletteId).textDisabled).width('100%')
        if (this.confirming) this.confirmSheet()
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }

  build() {
    Scroll() {
      Column({ space: 10 }) {
        this.header()
        if (this.loading && !this.snapshot) {
          Text('正在读取本机缓存…').id('cache_loading').fontSize(12)
            .fontColor(palette(this.paletteId).muted).width('100%')
        }
        this.totals()
        if (this.problem) {
          Text(this.problem).id('cache_error').fontSize(13)
            .fontColor(palette(this.paletteId).error).width('100%')
        }
        if (this.feedback) {
          Text(this.feedback).id('cache_feedback').fontSize(13)
            .fontColor(palette(this.paletteId).success).width('100%')
        }
        this.actions()
      }.width('100%').constraintSize({ maxWidth: 680 }).padding({ left: 16, right: 16, top: 12, bottom: 24 })
        .alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.Top).id('cache_cleanup_page')
  }
}
