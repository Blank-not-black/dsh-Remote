import { TurnResult } from '../services/TurnBranches';
import { copyDeviceText } from '../services/Clipboard';
import { PALETTE_KEY, palette } from '../services/Appearance';

// 回合结束条：内联紧凑行（约 30 高、透明底），动作以图标表示，用量/时间用 11sp 小字。
// 交互与 id 保持不变：复制 copy_result_<atSeq>、分支 fork_from_<assistantSeq>、
// 用量 turn_usage_<atSeq>、时间 turn_end_time_<atSeq>、明细 turn_breakdown_<atSeq>。
@Component
export struct TurnResultBar {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop result?: TurnResult = undefined;
  @Prop copyText: string = '';
  @Prop @Watch('syncRevealed') expanded: boolean = false;
  @Prop forkAvailable: boolean = false;
  @Prop forkEnabled: boolean = false;
  onFork: () => void = () => {};
  onToggle: () => void = () => {};
  @State private copying: boolean = false;
  // ForEach 的 item key 不变时子组件不会重建，父级 expanded 的更新到不了这里；
  // 本地镜像先让图标/明细即时切换，同时仍回调 onToggle 让页面状态与下一次重建保持一致。
  @State private revealed: boolean = false;
  @State private feedback: string = '';
  private visible: boolean = false;
  private appearance: number = 0;
  private timer: number = -1;

  aboutToAppear(): void {
    this.visible = true;
    this.copying = false;
    this.feedback = '';
    this.revealed = this.expanded;
  }

  aboutToDisappear(): void {
    this.visible = false;
    this.appearance++;
    clearTimeout(this.timer);
  }

  private syncRevealed(): void {
    this.revealed = this.expanded;
  }

  private toggleRevealed(): void {
    this.revealed = !this.revealed;
    this.onToggle();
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

  /** 1 位小数的紧凑用量：3.7M / 12.3k / 842；部分数据加 ~ 前缀。 */
  private compactCount(value: number): string {
    if (value >= 1000000) return (value / 1000000).toFixed(1) + 'M';
    if (value >= 1000) return (value / 1000).toFixed(1) + 'k';
    return String(value);
  }

  private usageLabel(): string {
    const total = this.result?.usage.totalTokens;
    if (total === undefined || !Number.isSafeInteger(total)) return '用量未知';
    return (this.result?.partial ? '~' : '') + this.compactCount(total) + ' tok';
  }

  /** 结束时间压缩成「12/7 10:02」；无效时间保持「时间未知」。 */
  private endedLabel(): string {
    const endedAt = this.result?.endedAt;
    if (endedAt === undefined || !Number.isFinite(endedAt)) return '时间未知';
    const date = new Date(endedAt);
    if (Number.isNaN(date.getTime())) return '时间未知';
    const pad = (value: number): string => value < 10 ? '0' + value : String(value);
    return (date.getMonth() + 1) + '/' + date.getDate() + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
  }

  @Builder
  private iconAction(symbol: string, label: string, id: string, enabled: boolean, action: () => void) {
    Button() {
      SymbolGlyph($r('sys.symbol.' + symbol)).fontSize(16)
        .fontColor([palette(this.paletteId).accentText])
    }
    .type(ButtonType.Normal)
    .width(28).height(28).padding(0).borderRadius(8)
    .backgroundColor(Color.Transparent)
    .enabled(enabled)
    .opacity(enabled ? 1 : 0.4)
    .id(id)
    .accessibilityText(label)
    .onClick(action)
  }

  @Builder
  private metric(label: string, value: string) {
    Row({ space: 6 }) {
      Text(label).fontSize(11.5).fontColor(palette(this.paletteId).muted)
      Text(value).fontSize(11.5).fontColor(palette(this.paletteId).ink)
    }
  }

  @Builder
  private breakdown() {
    Column({ space: 4 }) {
      if (this.result?.usage.totalTokens === undefined) {
        Text('主机未提供该回合的用量。').fontSize(11.5).fontColor(palette(this.paletteId).muted)
      } else {
        Row({ space: 18 }) {
          Column({ space: 3 }) {
            this.metric('输入', this.count(this.result?.usage.inputTokens))
            this.metric('缓存读取', this.count(this.result?.usage.cacheReadTokens))
          }.alignItems(HorizontalAlign.Start)
          Column({ space: 3 }) {
            this.metric('输出', this.count(this.result?.usage.outputTokens))
            this.metric('缓存写入', this.count(this.result?.usage.cacheWriteTokens))
          }.alignItems(HorizontalAlign.Start)
        }
        if (this.result?.breakdownPartial) {
          Text('此处显示已取得的用量明细。').fontSize(11)
            .fontColor(palette(this.paletteId).textDisabled)
        }
      }
    }.id('turn_breakdown_' + this.result?.atSeq).alignItems(HorizontalAlign.Start)
      .padding(8).borderRadius(8).backgroundColor(palette(this.paletteId).bg2)
  }

  build() {
    Column({ space: 6 }) {
      Row({ space: 6 }) {
        this.iconAction('rectangle_on_rectangle', '复制结果', 'copy_result_' + this.result?.atSeq,
          !!this.copyText && !this.copying, () => { void this.copy(); })
        if (this.feedback) {
          Text(this.feedback).fontSize(11).fontColor(palette(this.paletteId).muted)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        if (this.forkAvailable) {
          this.iconAction('arrowshape_turn_up_right', '从此处分支',
            'fork_from_' + this.result?.assistantSeq, this.forkEnabled, () => this.onFork())
        }
        Button({ type: ButtonType.Normal }) {
          Row({ space: 2 }) {
            Text(this.usageLabel()).fontSize(11).fontColor(palette(this.paletteId).muted)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            SymbolGlyph($r(this.revealed ? 'sys.symbol.chevron_up' : 'sys.symbol.chevron_down'))
              .fontSize(12).fontColor([palette(this.paletteId).muted])
          }
        }.type(ButtonType.Normal)
          .constraintSize({ minHeight: 28 }).padding({ left: 8, right: 6 }).borderRadius(8)
          .backgroundColor(Color.Transparent)
          .id('turn_usage_' + this.result?.atSeq)
          .accessibilityText(this.revealed ? '收起用量明细' : '展开用量明细')
          .accessibilitySelected(this.revealed)
          .onClick(() => this.toggleRevealed())
        Blank()
        Text(this.endedLabel()).id('turn_end_time_' + this.result?.atSeq).fontSize(11)
          .fontColor(palette(this.paletteId).textDisabled).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }.width('100%').constraintSize({ minHeight: 30 })
        .padding({ left: 4, right: 4 })
        .borderRadius(8).alignItems(VerticalAlign.Center)
      if (this.revealed) {
        this.breakdown()
      }
    }.id('turn_result_' + this.result?.atSeq).width('100%').alignItems(HorizontalAlign.Start)
  }
}
