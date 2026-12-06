import { common } from '@kit.AbilityKit';
import { CacheCategoryUsage, CacheUsageSnapshot, cacheClearText, formatCacheSize } from '../services/CacheUsageFormat';
import type { CacheKind } from '../services/CacheUsageFormat';
import { CacheClearKind, CacheClearResult, clearAll, clearHistory, clearImages, clearTemp,
  scanCacheUsage } from '../services/CacheUsage';
import { PALETTE_KEY, palette } from '../services/Appearance';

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
  private categoryRow(row: CacheCategoryUsage) {
    Row({ space: 10 }) {
      Column({ space: 3 }) {
        Text(row.label).fontSize(16).fontColor(palette(this.paletteId).ink)
        Text(row.entries + ' 项').fontSize(13).fontColor(palette(this.paletteId).muted)
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      Text(formatCacheSize(row.bytes)).fontSize(16).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink)
    }.id('cache_row_' + row.kind).width('100%').padding(12)
      .backgroundColor(palette(this.paletteId).surface).borderRadius(12)
  }

  @Builder
  private confirmRow() {
    Column({ space: 8 }) {
      Text(this.confirmText()).fontSize(14).fontColor(palette(this.paletteId).ink).width('100%')
      Text('只删除本机缓存，不会移除已保存主机、连接凭据、偏好或当前草稿。')
        .fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
      Row({ space: 8 }) {
        Button('取消').id('cache_confirm_cancel').type(ButtonType.Normal).layoutWeight(1)
          .enabled(!this.busy).onClick(() => this.confirming = '')
        Button('确认清理').id('cache_confirm_clear').type(ButtonType.Normal).layoutWeight(1)
          .enabled(!this.busy).backgroundColor($r('app.color.danger')).fontColor(Color.White)
          .onClick(() => this.confirmClear())
      }.width('100%')
    }.id('cache_confirm').width('100%').padding(12).backgroundColor(palette(this.paletteId).surface).borderRadius(12)
  }

  @Builder
  private totals() {
    if (this.snapshot) {
      Column({ space: 6 }) {
        Text('本机缓存合计').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
        Text(formatCacheSize(this.snapshot.bytes)).id('cache_total_size').fontSize(30)
          .fontWeight(FontWeight.Bold).fontColor(palette(this.paletteId).accentText).width('100%')
        Text(this.snapshot.entries + ' 项').id('cache_total_entries').fontSize(13)
          .fontColor(palette(this.paletteId).muted).width('100%')
      }.width('100%').padding(16).backgroundColor(palette(this.paletteId).surface).borderRadius(16)
      ForEach(this.snapshot.categories, (row: CacheCategoryUsage) => {
        this.categoryRow(row)
      }, (row: CacheCategoryUsage) => row.kind)
    }
  }

  @Builder
  private actions() {
    if (this.snapshot) {
      Column({ space: 8 }) {
        Text('清理').fontSize(17).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink).width('100%')
        Button('清理图片缓存').id('cache_clear_images').type(ButtonType.Normal).width('100%')
          .enabled(this.interactive() && this.entriesOf('images') > 0)
          .onClick(() => this.confirming = 'images')
        if (this.category('history')) {
          Button('清理历史缓存').id('cache_clear_history').type(ButtonType.Normal).width('100%')
            .enabled(this.interactive() && this.entriesOf('history') > 0)
            .onClick(() => this.confirming = 'history')
        }
        Button('清理临时文件').id('cache_clear_temp').type(ButtonType.Normal).width('100%')
          .enabled(this.interactive() && this.entriesOf('temp') > 0)
          .onClick(() => this.confirming = 'temp')
        Button('清理全部缓存').id('cache_clear_all').type(ButtonType.Normal).width('100%')
          .enabled(this.interactive() && (this.snapshot?.entries ?? 0) > 0)
          .onClick(() => this.confirming = 'all')
        Text('清理只删除本机缓存，保留已保存主机、连接凭据、偏好与当前草稿。进行中的下载或上传可能中断。')
          .fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
        if (this.confirming) this.confirmRow()
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }

  build() {
    Scroll() {
      Column({ space: 16 }) {
        Row({ space: 12 }) {
          Button('返回').id('cache_back').type(ButtonType.Normal).onClick(this.onExit)
          Text('本地数据').fontSize(24).fontWeight(FontWeight.Bold).fontColor(palette(this.paletteId).ink).layoutWeight(1)
          Button('刷新').id('cache_refresh').type(ButtonType.Normal).enabled(this.interactive())
            .onClick(() => { void this.refresh(); })
        }.width('100%')
        Text('查看并清理本机缓存。统计不含系统数据库索引等额外开销。')
          .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
        if (this.loading && !this.snapshot) {
          Text('正在读取本机缓存…').id('cache_loading').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
        }
        this.totals()
        if (this.problem) {
          Text(this.problem).id('cache_error').fontSize(14).fontColor($r('app.color.danger')).width('100%')
        }
        if (this.feedback) {
          Text(this.feedback).id('cache_feedback').fontSize(14).fontColor(palette(this.paletteId).ink).width('100%')
        }
        this.actions()
      }.width('100%').constraintSize({ maxWidth: 680 }).padding(16).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.Top).id('cache_cleanup_page')
  }
}
