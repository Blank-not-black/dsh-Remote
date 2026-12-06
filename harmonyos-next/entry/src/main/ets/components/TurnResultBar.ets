import { LengthMetrics } from '@kit.ArkUI';
import { TurnResult } from '../services/TurnBranches';
import { copyDeviceText } from '../services/Clipboard';
import { PALETTE_KEY, palette } from '../services/Appearance';

@Component
export struct TurnResultBar {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop result?: TurnResult = undefined;
  @Prop copyText: string = '';
  @Prop expanded: boolean = false;
  @Prop forkAvailable: boolean = false;
  @Prop forkEnabled: boolean = false;
  onFork: () => void = () => {};
  onToggle: () => void = () => {};
  @State private copying: boolean = false;
  @State private feedback: string = '';
  private visible: boolean = false;
  private appearance: number = 0;
  private timer: number = -1;

  aboutToAppear(): void {
    this.visible = true;
    this.copying = false;
    this.feedback = '';
  }

  aboutToDisappear(): void {
    this.visible = false;
    this.appearance++;
    clearTimeout(this.timer);
  }

  private async copy(): Promise<void> {
    if (!this.visible || this.copying || !this.copyText) return;
    const appearance = this.appearance;
    this.copying = true;
    clearTimeout(this.timer);
    try {
      await copyDeviceText(this.copyText);
      if (this.visible && appearance === this.appearance) this.feedback = '已复制';
    } catch {
      if (this.visible && appearance === this.appearance) this.feedback = '复制失败';
    } finally {
      if (this.visible && appearance === this.appearance) {
        this.copying = false;
        this.timer = setTimeout(() => this.feedback = '', 2500);
      }
    }
  }

  private count(value?: number): string {
    return value === undefined || !Number.isSafeInteger(value) ? '—' : String(value);
  }

  private usageLabel(): string {
    const total = this.count(this.result?.usage.totalTokens);
    return (this.result?.partial && total !== '—' ? '已知用量 ' : '用量 ') +
      (total === '—' ? total : total + ' tok');
  }

  @Builder
  private actionRow() {
    Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(6) } }) {
      Button(this.feedback || '复制结果').id('copy_result_' + this.result?.atSeq).type(ButtonType.Normal)
        .height(36).borderRadius(9).fontSize(13).enabled(!!this.copyText && !this.copying)
        .onClick(() => { void this.copy(); })
      if (this.forkAvailable) {
        Button('从此处分支').id('fork_from_' + this.result?.assistantSeq).type(ButtonType.Normal)
          .height(36).borderRadius(9).fontSize(13).enabled(this.forkEnabled).onClick(() => this.onFork())
      }
      Button(this.usageLabel()).id('turn_usage_' + this.result?.atSeq).type(ButtonType.Normal)
        .height(36).borderRadius(9).fontSize(13).accessibilitySelected(this.expanded).onClick(() => this.onToggle())
    }.width('100%')
  }

  @Builder
  private breakdown() {
    if (this.result?.usage.totalTokens === undefined) {
      Text('主机未提供该回合的用量。').fontSize(13).fontColor(palette(this.paletteId).muted)
    } else {
      Column({ space: 5 }) {
        Text('输入 ' + this.count(this.result?.usage.inputTokens)).fontSize(13).fontColor(palette(this.paletteId).ink)
        Text('输出 ' + this.count(this.result?.usage.outputTokens)).fontSize(13).fontColor(palette(this.paletteId).ink)
        Text('缓存读取 ' + this.count(this.result?.usage.cacheReadTokens)).fontSize(13).fontColor(palette(this.paletteId).ink)
        Text('缓存写入 ' + this.count(this.result?.usage.cacheWriteTokens)).fontSize(13).fontColor(palette(this.paletteId).ink)
        if (this.result?.breakdownPartial) {
          Text('此处显示已取得的用量明细。').fontSize(13).fontColor(palette(this.paletteId).muted)
        }
      }.id('turn_breakdown_' + this.result?.atSeq).width('100%').alignItems(HorizontalAlign.Start)
    }
  }

  build() {
    Column({ space: 8 }) {
      Text(this.result?.endedAt === undefined ? '结束时间未知' : '结束 ' + new Date(this.result.endedAt).toLocaleString())
        .id('turn_end_time_' + this.result?.atSeq).fontSize(13).fontColor(palette(this.paletteId).muted)
      this.actionRow()
      if (this.expanded) {
        this.breakdown()
      }
    }.id('turn_result_' + this.result?.atSeq).alignItems(HorizontalAlign.Start)
      .width('91%').constraintSize({ maxWidth: 580 }).padding({ left: 13, right: 13, top: 12, bottom: 12 })
      .borderRadius(palette(this.paletteId).radius).backgroundColor(palette(this.paletteId).surface)
      .border({ width: 1, color: palette(this.paletteId).line })
  }
}
