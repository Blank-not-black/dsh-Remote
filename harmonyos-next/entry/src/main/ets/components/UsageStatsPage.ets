import type { Connection } from '../services/ConnectionStore';
import { Gateway, GatewayError } from '../services/Gateway';
import { UsageBucket, UsageDay, UsageDetail, UsageHour, UsageModel, UsageSummary,
  costEstimate, tokenCount } from '../services/UsageStats';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { UiChip, UiGroup, UiGroupHead, UiIconButton, UiPageHead, UiRow } from './UiKit';

// 用量统计：页头 + 范围 chip + 合计分组 + 每日用量分组 + 明细分组（对齐 Android 新版「分组标题 + 容器 + 行」）。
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
      Text(title).fontSize(12).fontColor(palette(this.paletteId).muted).layoutWeight(1)
      Text(value).fontSize(13).fontWeight(600).fontColor(palette(this.paletteId).ink)
    }.width('100%')
  }

  @Builder
  private totals(bucket: () => UsageBucket | undefined) {
    if (bucket()) {
      Column() {
        UiGroupHead({ title: 'Token 用量', viewId: 'usage_totals' })
        UiGroup({ viewId: 'usage_totals_group', translucent: true }) {
          Column({ space: 10 }) {
            Text('Token 总量').fontSize(11).fontColor(palette(this.paletteId).muted).width('100%')
            Text(tokenCount(bucket()?.tokens ?? 0)).id('usage_total_tokens').fontSize(30)
              .fontWeight(700).fontColor(palette(this.paletteId).accentText).width('100%')
            this.metric('输入', tokenCount(bucket()?.input ?? 0))
            this.metric('输出', tokenCount(bucket()?.output ?? 0))
            this.metric('缓存读取', tokenCount(bucket()?.cacheRead ?? 0))
            this.metric('缓存写入', tokenCount(bucket()?.cacheWrite ?? 0))
            if (bucket()) {
              this.metric('网关估算费用', costEstimate(bucket() as UsageBucket))
              Text('估算覆盖网关已计价的模型。').fontSize(11)
                .fontColor(palette(this.paletteId).textDisabled).width('100%')
            }
          }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 14, right: 14, top: 12, bottom: 12 })
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  private notice() {
    if (this.loading) {
      Text('正在读取用量…').id('usage_loading').fontSize(12)
        .fontColor(palette(this.paletteId).muted).width('100%')
    } else if (this.problem) {
      Text(this.problem).id('usage_error').fontSize(13)
        .fontColor(palette(this.paletteId).error).width('100%')
    }
  }

  @Builder
  private rangePicker() {
    Row({ space: 8 }) {
      ForEach([7, 30, 90], (days: number) => {
        UiChip({ label: '近 ' + days + ' 天', viewId: 'usage_range_' + days,
          current: this.range === days, onTap: () => this.selectRange(days) })
          .id('usage_range_' + days).accessibilitySelected(this.range === days)
      }, (days: number) => String(days))
    }.width('100%')
  }

  // 每日用量：一张容器里的行，行内保留原来的比例条。
  @Builder
  private overview() {
    this.rangePicker()
    this.notice()
    if (this.summary) {
      if (!this.summary.total.tokens) {
        Text('所选范围暂无 Token 用量。').id('usage_empty').fontSize(13)
          .fontColor(palette(this.paletteId).muted).width('100%')
      } else {
        this.totals(() => this.summary?.total)
        Column() {
          UiGroupHead({ title: '每日用量', viewId: 'usage_days' })
          UiGroup({ viewId: 'usage_days_group', translucent: true }) {
            ForEach(this.summary.days, (day: UsageDay, index: number) => {
              Column({ space: 5 }) {
                Row({ space: 8 }) {
                  Text(day.date).fontSize(14).fontColor(palette(this.paletteId).ink).layoutWeight(1)
                  Text(tokenCount(day.total.tokens)).fontSize(13).fontWeight(600)
                    .fontColor(palette(this.paletteId).ink)
                  Text('›').fontSize(19).fontColor(palette(this.paletteId).muted)
                }.width('100%').alignItems(VerticalAlign.Center)
                Progress({ value: day.total.tokens, total: this.summary?.maxDailyTokens || 1, type: ProgressType.Linear })
                  .color(palette(this.paletteId).accent).width('100%').accessibilityLevel('no')
              }
              .id('usage_day_' + day.date)
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding({ left: 14, right: 14, top: 10, bottom: 10 })
              .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
              .onClick(() => this.openDay(day))
            }, (day: UsageDay) => day.date + ':' + day.total.tokens)
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }
    }
  }

  @Builder
  private dayDetails() {
    if (this.selected) {
      this.totals(() => this.selected?.total)
      if (this.selected.peak && this.selected.off) {
        Column() {
          UiGroupHead({ title: '峰谷用量', viewId: 'usage_peak' })
          UiGroup({ viewId: 'usage_peak_card', translucent: true }) {
            Column({ space: 8 }) {
              this.metric('峰时 Token', tokenCount(this.selected.peak.tokens))
              this.metric('谷时 Token', tokenCount(this.selected.off.tokens))
            }.width('100%').alignItems(HorizontalAlign.Start)
              .padding({ left: 14, right: 14, top: 12, bottom: 12 })
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }
      if (this.selected.models.length) {
        Column() {
          UiGroupHead({ title: '按模型', viewId: 'usage_models' })
          UiGroup({ viewId: 'usage_models_group', translucent: true }) {
            ForEach(this.selected.models, (row: UsageModel, index: number) => {
              UiRow({ controlId: 'usage_model_row_' + row.name, title: row.name,
                description: 'Token ' + tokenCount(row.total.tokens) + ' · 估算 ' + costEstimate(row.total),
                symbol: 'list_bullet', first: index === 0 })
            }, (row: UsageModel) => row.name)
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }
      Column() {
        UiGroupHead({ title: '有用量的小时', viewId: 'usage_hours' })
        this.notice()
        if (this.detail?.hours.length === 0) {
          Text('该日暂无小时记录。').id('usage_day_empty').fontSize(13)
            .fontColor(palette(this.paletteId).muted).width('100%')
        }
        if ((this.detail?.hours.length ?? 0) > 0) {
          UiGroup({ viewId: 'usage_hour_card', translucent: true }) {
            ForEach(this.detail?.hours ?? [], (row: UsageHour, index: number) => {
              Row({ space: 8 }) {
                Text(String(row.hour).padStart(2, '0') + ':00').fontSize(13)
                  .fontColor(palette(this.paletteId).ink).layoutWeight(1)
                Text(row.period === 'peak' ? '峰时' : '谷时').fontSize(11)
                  .fontColor(row.period === 'peak' ? palette(this.paletteId).warning : palette(this.paletteId).muted)
                Text(tokenCount(row.total.tokens) + ' Token').fontSize(13)
                  .fontColor(palette(this.paletteId).ink)
              }.id('usage_hour_' + row.hour).width('100%')
                .padding({ left: 14, right: 14, top: 10, bottom: 10 })
                .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
            }, (row: UsageHour) => String(row.hour))
          }
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  private header() {
    Row({ space: 10 }) {
      UiIconButton({ label: '←', viewId: 'usage_back_icon', onTap: () => this.back() }).id('usage_back')
      Column() {
        UiPageHead({ title: this.selected?.date ?? '用量统计', subtitle: '北京时间 · 近 ' + this.range + ' 天',
          viewId: 'usage' }) {
          if (!this.selected) {
            UiChip({ label: '刷新', viewId: 'usage_refresh_chip', isEnabled: !this.loading,
              onTap: () => { void this.load(); } }).id('usage_refresh')
          }
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.width('100%').alignItems(VerticalAlign.Center)
  }

  build() {
    Column({ space: 10 }) {
      this.header()
      Scroll(this.scroller) {
        Column({ space: 14 }) {
          if (this.selected) this.dayDetails()
          else this.overview()
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ bottom: 24 })
      }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
    }.id('usage_page').width('100%').height('100%').constraintSize({ maxWidth: 700 })
      .padding({ left: 16, right: 16, top: 12 })
  }
}
