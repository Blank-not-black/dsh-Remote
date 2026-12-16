import { PALETTE_KEY, palette } from '../services/Appearance';
import { copyDeviceText } from '../services/Clipboard';
import { messageClock, messageUsageLabel } from '../services/MessageMeta';
import type { TurnUsage } from '../services/TurnBranches';

// 逐条助手消息的紧凑 meta：复制本条 + 单条用量 + 单条时间。
// 样式对齐回合结束条（TurnResultBar）：无边框、透明底、icon-only 28 高、11sp 小字；
// 回合条已有「复制全轮 / 分叉 / 结束时间」，这里只补单条信息，不重复那些动作。
@Component
export struct MessageMetaBar {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop viewKey: string = '';
  @Prop text: string = '';
  @Prop time?: number | string = undefined;
  @Prop usage?: TurnUsage = undefined;
  @State private feedback: string = '';
  @State private copying: boolean = false;
  private visible: boolean = false;
  private appearance: number = 0;
  private timer: number = -1;

  aboutToAppear(): void {
    this.visible = true;
    this.feedback = '';
  }

  aboutToDisappear(): void {
    this.visible = false;
    this.appearance++;
    clearTimeout(this.timer);
  }

  private clock(): string {
    return messageClock(this.time);
  }

  private tokens(): string {
    return messageUsageLabel(this.usage);
  }

  private async copy(): Promise<void> {
    if (!this.visible || this.copying || !this.text) return;
    const appearance = this.appearance;
    this.copying = true;
    clearTimeout(this.timer);
    try {
      await copyDeviceText(this.text);
      if (this.visible && appearance === this.appearance) this.feedback = '已复制';
    } catch {
      if (this.visible && appearance === this.appearance) this.feedback = '复制失败';
    } finally {
      if (this.visible && appearance === this.appearance) {
        this.copying = false;
        this.timer = setTimeout(() => this.feedback = '', 1500);
      }
    }
  }

  build() {
    Row({ space: 6 }) {
      if (this.text) {
        Button() {
          SymbolGlyph($r('sys.symbol.rectangle_on_rectangle')).fontSize(16)
            .fontColor([palette(this.paletteId).accentText])
        }
        .type(ButtonType.Normal)
        .width(28).height(28).padding(0).borderRadius(8)
        .backgroundColor(Color.Transparent)
        .enabled(!this.copying)
        .opacity(this.copying ? 0.4 : 1)
        .id('copy_message_' + this.viewKey)
        .accessibilityText('复制本条消息')
        .onClick(() => { void this.copy(); })
        if (this.feedback) {
          Text(this.feedback).fontSize(11).fontColor(palette(this.paletteId).muted)
            .maxLines(1).id('message_copied_' + this.viewKey)
        }
      }
      if (this.tokens() !== '') {
        Text(this.tokens()).fontSize(11).fontColor(palette(this.paletteId).muted)
          .maxLines(1).id('message_usage_' + this.viewKey)
      }
      Blank()
      if (this.clock() !== '') {
        Text(this.clock()).fontSize(11).fontColor(palette(this.paletteId).textDisabled)
          .maxLines(1).id('message_time_' + this.viewKey)
      }
    }.width('100%').constraintSize({ minHeight: 30 })
      .padding({ left: 4, right: 4 })
      .alignItems(VerticalAlign.Center)
  }
}
