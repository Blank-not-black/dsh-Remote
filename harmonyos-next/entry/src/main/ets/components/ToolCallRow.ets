import { PALETTE_KEY, palette } from '../services/Appearance';
import { ToolBlockView, toolStatusText } from '../services/ToolBlocks';

// 历史工具调用的折叠行：一行摘要（› ✦ + 工具名 + 状态/行数），默认收起；
// 点击展开参数/输出（bg2 + 1px line + radius 10，最高 260 内部滚动）。
// 视觉语言与对话页进行中的「思考过程」折叠行一致（codeBg + radius 10 + 40 高）。
@Component
export struct ToolCallRow {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  // ForEach 的 item key 不变时子组件不会重建；本地镜像先让展开即时切换，同时回调页面状态。
  @Prop @Watch('syncExpanded') expanded: boolean = false;
  @Prop viewKey: string = '';
  @Prop tool: ToolBlockView = { key: '', callId: '', name: '', input: '', output: '', status: 'unknown',
    lines: 0, resultSeq: 0 };
  onToggle: () => void = () => {};
  @State private open: boolean = false;

  aboutToAppear(): void {
    this.open = this.expanded;
  }

  private syncExpanded(): void {
    this.open = this.expanded;
  }

  private toggle(): void {
    this.open = !this.open;
    this.onToggle();
  }

  private statusColor(): ResourceColor {
    if (this.tool.status === 'failed') return palette(this.paletteId).error;
    if (this.tool.status === 'unknown') return palette(this.paletteId).textDisabled;
    return palette(this.paletteId).muted;
  }

  @Builder
  private section(label: string, value: string) {
    Column({ space: 4 }) {
      Text(label).fontSize(11).fontColor(palette(this.paletteId).muted)
      Text(value).fontSize(12).fontFamily('monospace').fontColor(palette(this.paletteId).ink)
        .width('100%').wordBreak(WordBreak.BREAK_WORD).lineHeight(18)
        .copyOption(CopyOptions.LocalDevice)
        .textSelectable(TextSelectableMode.SELECTABLE_UNFOCUSABLE)
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private detail() {
    Column({ space: 10 }) {
      if (this.tool.input) {
        this.section('参数', this.tool.input)
      }
      if (this.tool.output) {
        this.section(this.tool.status === 'failed' ? '错误输出' : '输出', this.tool.output)
      }
      if (!this.tool.input && !this.tool.output) {
        Text('没有可显示的内容。').fontSize(11).fontColor(palette(this.paletteId).muted)
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(10)
      .borderRadius(10)
      .backgroundColor(palette(this.paletteId).bg2)
      .border({ width: 1, color: palette(this.paletteId).line })
      .id('tool_row_body_' + this.viewKey)
  }

  build() {
    Column({ space: 6 }) {
      Row({ space: 6 }) {
        Text(this.open ? '⌄' : '›').fontSize(13).fontColor(palette(this.paletteId).muted)
          .width(14).textAlign(TextAlign.Center)
        Text('✦').fontSize(12).fontColor(palette(this.paletteId).muted)
        Text(this.tool.name).fontSize(13).fontWeight(600).fontColor(palette(this.paletteId).ink)
          .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(toolStatusText(this.tool)).fontSize(11).fontColor(this.statusColor()).maxLines(1)
      }.width('100%').height(40).padding({ left: 12, right: 12 })
        .alignItems(VerticalAlign.Center)
        .backgroundColor(palette(this.paletteId).codeBg)
        .borderRadius(10)
        .id('tool_row_' + this.viewKey)
        .accessibilityText('工具调用 ' + this.tool.name + '，' + toolStatusText(this.tool) +
          (this.open ? '，已展开' : '，已折叠'))
        .accessibilitySelected(this.open)
        .onClick(() => this.toggle())
      if (this.open) {
        Scroll() {
          this.detail()
        }.width('100%').constraintSize({ maxHeight: 260 }).scrollBar(BarState.Auto)
          .edgeEffect(EdgeEffect.None)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
