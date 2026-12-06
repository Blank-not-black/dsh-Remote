import type { Connection } from '../services/ConnectionStore';
import { Gateway, GatewayError } from '../services/Gateway';
import { UsageBucket, UsageDay, UsageDetail, UsageHour, UsageModel, UsageSummary,
  costEstimate, tokenCount } from '../services/UsageStats';
import { PALETTE_KEY, palette } from '../services/Appearance';

@Component
export struct UsageStatsPage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop connection: Connection = { address: '', token: '' };
  @Prop @Watch('back') backSignal: number = 0;
  onExit: () => void = () => {};
  @State private range: number = 7;
  @State private summary?: UsageSummary = undefined;
  @State private selected?: UsageDay = undefined;
  @State private detail?: UsageDetail = undefined;
  @State private loading: boolean = false;
  @State private problem: string = '';
  private readonly scroller: Scroller = new Scroller();
  private overviewOffset: number = 0;
  private scrollTimer: number = -1;
  private reader?: Gateway;
  private generation: number = 0;

  aboutToAppear(): void {
    this.reader = new Gateway(this.connection);
    void this.load();
  }

  aboutToDisappear(): void {
    this.generation++;
    clearTimeout(this.scrollTimer);
    this.reader?.close();
    this.reader = undefined;
  }

  private async load(): Promise<void> {
    const reader = this.reader;
    if (!reader) return;
    const id = ++this.generation;
    const date = this.selected?.date;
    this.loading = true;
    this.problem = '';
    if (date) this.detail = undefined;
    else this.summary = undefined;
    try {
      if (date) {
        const detail = await reader.usageDetail(date);
        if (id === this.generation) this.detail = detail;
      } else {
        const summary = await reader.usageSummary(this.range);
        if (id === this.generation) this.summary = summary;
      }
    } catch (error) {
      if (id !== this.generation) return;
      const code = error instanceof GatewayError ? error.status : 0;
      this.problem = code === 404 || code === 503 ? '此网关暂未提供用量统计。' :
        error instanceof GatewayError ? error.message : '暂时无法读取用量。';
    } finally {
      if (id === this.generation) this.loading = false;
    }
  }

  private selectRange(days: number): void {
    if (days === this.range) return;
    this.range = days;
    void this.load();
  }

  private back(): void {
    if (!this.selected) {
      this.onExit();
      return;
    }
    this.generation++;
    this.selected = undefined;
    this.detail = undefined;
    this.loading = false;
    this.problem = '';
    this.restoreScroll(this.overviewOffset);
  }

  private openDay(day: UsageDay): void {
    this.overviewOffset = this.scroller.currentOffset().yOffset;
    this.selected = day;
    this.restoreScroll(0);
    void this.load();
  }

  private restoreScroll(offset: number): void {
    clearTimeout(this.scrollTimer);
    this.scrollTimer = setTimeout(() => {
      if (this.reader) this.scroller.scrollTo({ xOffset: 0, yOffset: offset });
    }, 30);
  }

  @Builder
  private metric(title: string, value: string) {
    Row({ space: 8 }) {
      Text(title).fontSize(14).fontColor(palette(this.paletteId).muted).layoutWeight(1)
      Text(value).fontSize(15).fontColor(palette(this.paletteId).ink)
    }.width('100%')
  }

  @Builder
  private totals(bucket: () => UsageBucket | undefined) {
    if (bucket()) {
      Column({ space: 10 }) {
        Text('Token 总量').fontSize(15).fontColor(palette(this.paletteId).muted).width('100%')
        Text(tokenCount(bucket()?.tokens ?? 0)).id('usage_total_tokens').fontSize(30)
          .fontWeight(FontWeight.Bold).fontColor(palette(this.paletteId).accentText).width('100%')
        this.metric('输入', tokenCount(bucket()?.input ?? 0))
        this.metric('输出', tokenCount(bucket()?.output ?? 0))
        this.metric('缓存读取', tokenCount(bucket()?.cacheRead ?? 0))
        this.metric('缓存写入', tokenCount(bucket()?.cacheWrite ?? 0))
        if (bucket()) {
          this.metric('网关估算费用', costEstimate(bucket() as UsageBucket))
          Text('估算覆盖网关已计价的模型。').fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
        }
      }.width('100%').padding(14).borderRadius(14).backgroundColor(palette(this.paletteId).surface)
    }
  }

  @Builder
  private notice() {
    if (this.loading) {
      Text('正在读取用量…').id('usage_loading').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
    } else if (this.problem) {
      Text(this.problem).id('usage_error').fontSize(14).fontColor($r('app.color.danger')).width('100%')
    }
  }

  @Builder
  private overview() {
    Row({ space: 8 }) {
      ForEach([7, 30, 90], (days: number) => {
        Button('近 ' + days + ' 天').id('usage_range_' + days).type(ButtonType.Normal).layoutWeight(1)
          .backgroundColor(this.range === days ? palette(this.paletteId).accent : palette(this.paletteId).surface)
          .fontColor(this.range === days ? Color.White : palette(this.paletteId).ink)
          .accessibilitySelected(this.range === days).onClick(() => this.selectRange(days))
      }, (days: number) => String(days))
    }.width('100%')
    this.notice()
    if (this.summary) {
      if (!this.summary.total.tokens) {
        Text('所选范围暂无 Token 用量。').id('usage_empty').fontSize(15).fontColor(palette(this.paletteId).muted).width('100%')
      } else {
        this.totals(() => this.summary?.total)
        Text('每日用量').fontSize(17).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink).width('100%')
        Column({ space: 5 }) {
          ForEach(this.summary.days, (day: UsageDay) => {
            Button({ type: ButtonType.Normal }) {
              Column({ space: 5 }) {
                Row({ space: 8 }) {
                  Text(day.date).fontSize(14).fontColor(palette(this.paletteId).ink).layoutWeight(1)
                  Text(tokenCount(day.total.tokens)).fontSize(14).fontColor(palette(this.paletteId).ink)
                }.width('100%')
                Progress({ value: day.total.tokens, total: this.summary?.maxDailyTokens || 1, type: ProgressType.Linear })
                  .color(palette(this.paletteId).accent).width('100%').accessibilityLevel('no')
              }.width('100%')
            }.id('usage_day_' + day.date).padding(8).width('100%').borderRadius(9)
              .backgroundColor(palette(this.paletteId).surface).onClick(() => this.openDay(day))
          }, (day: UsageDay) => day.date + ':' + day.total.tokens)
        }.width('100%')
      }
    }
  }

  @Builder
  private dayDetails() {
    if (this.selected) {
      this.totals(() => this.selected?.total)
      if (this.selected.peak && this.selected.off) {
        Column({ space: 8 }) {
          Text('峰谷用量').fontSize(17).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink).width('100%')
          this.metric('峰时 Token', tokenCount(this.selected.peak.tokens))
          this.metric('谷时 Token', tokenCount(this.selected.off.tokens))
        }.width('100%').padding(14).borderRadius(14).backgroundColor(palette(this.paletteId).surface)
      }
      if (this.selected.models.length) {
        Column({ space: 8 }) {
          Text('按模型').fontSize(17).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink).width('100%')
          ForEach(this.selected.models, (row: UsageModel) => {
            Column({ space: 4 }) {
              Text(row.name).fontSize(15).fontColor(palette(this.paletteId).ink).width('100%').wordBreak(WordBreak.BREAK_ALL)
              this.metric('Token', tokenCount(row.total.tokens))
              this.metric('估算费用', costEstimate(row.total))
            }.width('100%').padding({ bottom: 5 })
          }, (row: UsageModel) => row.name)
        }.width('100%').padding(14).borderRadius(14).backgroundColor(palette(this.paletteId).surface)
      }
      Text('有用量的小时').fontSize(17).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink).width('100%')
      this.notice()
      if (this.detail?.hours.length === 0) {
        Text('该日暂无小时记录。').id('usage_day_empty').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
      }
      ForEach(this.detail?.hours ?? [], (row: UsageHour) => {
        Row({ space: 8 }) {
          Text(String(row.hour).padStart(2, '0') + ':00').fontSize(15).fontColor(palette(this.paletteId).ink).layoutWeight(1)
          Text(row.period === 'peak' ? '峰时' : '谷时').fontSize(13).fontColor(palette(this.paletteId).muted)
          Text(tokenCount(row.total.tokens) + ' Token').fontSize(14).fontColor(palette(this.paletteId).ink)
        }.id('usage_hour_' + row.hour).width('100%').padding(10).backgroundColor(palette(this.paletteId).surface).borderRadius(9)
      }, (row: UsageHour) => String(row.hour))
    }
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 10 }) {
        Button('返回').id('usage_back').type(ButtonType.Normal).onClick(() => this.back())
        Text(this.selected?.date ?? '用量统计').layoutWeight(1).fontSize(22)
          .fontWeight(FontWeight.Bold).fontColor(palette(this.paletteId).ink)
        Button('刷新').id('usage_refresh').type(ButtonType.Normal).enabled(!this.loading).onClick(() => { void this.load(); })
      }.width('100%')
      Text('北京时间').fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
      Scroll(this.scroller) {
        Column({ space: 10 }) {
          if (this.selected) this.dayDetails()
          else this.overview()
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).align(Alignment.Top)
    }.id('usage_page').width('100%').height('100%').constraintSize({ maxWidth: 700 }).padding(16)
  }
}
