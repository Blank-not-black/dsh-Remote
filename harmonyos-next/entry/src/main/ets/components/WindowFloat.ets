import { FONT, PALETTE_KEY, palette } from '../services/Appearance';
import { UI_LANGUAGE, uiLabel } from '../services/UiLabels';
import { floatAxis, WindowHistory } from '../services/WindowHistory';
import type { Connection } from '../services/ConnectionStore';
import { CuaPreviewPanel } from './HostToolPanels';
import { UiChip, UiIconButton } from './UiKit';

@Component
export struct WindowFloat {
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop connection: Connection = { address: '', token: '' };
  @Prop info: WindowHistory = { available: false, shots: [] };
  @Prop sessionId: string = '';
  @Prop scope: string = '';
  @Prop running: boolean = false;
  @Prop pending: boolean = false;
  @Prop expanded: boolean = false;
  @Prop availableWidth: number = 360;
  @Prop availableHeight: number = 640;
  isCurrent: (scope: string) => boolean = () => false;
  onExpand: () => void = () => {};
  onCollapse: () => void = () => {};
  onDismiss: () => void = () => {};
  onReview: () => void = () => {};
  onStop: () => void = () => {};
  @State private x: number = -1;
  @State private y: number = -1;
  @State private full: boolean = false;
  private startX: number = 0;
  private startY: number = 0;

  private panelWidth(): number {
    if (!this.expanded) return 104;
    return Math.min(this.full ? 900 : 390, Math.max(160, this.availableWidth - 16));
  }

  private panelHeight(): number {
    if (!this.expanded) return 44;
    return Math.max(112, Math.min(this.availableHeight - 16, this.full ? this.availableHeight : this.availableHeight * 0.69, this.full ? 1200 : 548));
  }

  private left(): number {
    const edge = this.availableWidth - this.panelWidth();
    return floatAxis(this.full && this.expanded ? edge / 2 : this.x >= 0 ? this.x : edge, 0, this.availableWidth, this.panelWidth());
  }

  private top(): number {
    const edge = this.availableHeight - this.panelHeight();
    return floatAxis(this.full && this.expanded ? edge / 2 : this.y >= 0 ? this.y : edge * 0.38, 0,
      this.availableHeight, this.panelHeight());
  }

  private startDrag(): void {
    this.startX = this.left();
    this.startY = this.top();
  }

  private drag(event: GestureEvent): void {
    if (this.expanded && this.full) return;
    this.x = floatAxis(this.startX, event.offsetX, this.availableWidth, this.panelWidth());
    this.y = floatAxis(this.startY, event.offsetY, this.availableHeight, this.panelHeight());
  }

  @Builder
  private header() {
    Row({ space: 6 }) {
      Column({ space: 2 }) {
        Text(uiLabel(this.pending ? '电脑操作 · 待确认' : '电脑画面', this.uiLanguage))
          .fontColor(this.pending ? palette(this.paletteId).error : palette(this.paletteId).ink)
          .fontSize(FONT.body).fontWeight(600).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(uiLabel(this.running ? '进行中' : '截图模式', this.uiLanguage) +
          (this.info.app ? ' · ' + this.info.app : '')).fontColor(palette(this.paletteId).muted)
          .fontSize(FONT.caption).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.alignItems(HorizontalAlign.Start).layoutWeight(1).height(45).justifyContent(FlexAlign.Center)
        .id('window_drag').gesture(PanGesture({ distance: 6 }).onActionStart(() => this.startDrag())
          .onActionUpdate((event: GestureEvent) => this.drag(event)))
      UiIconButton({ label: this.full ? '↙' : '↗', viewId: 'window_fit', onTap: () => { this.full = !this.full; } })
      UiIconButton({ label: '−', viewId: 'window_minimize', onTap: () => { this.full = false; this.onCollapse(); } })
      UiIconButton({ symbol: 'xmark', viewId: 'window_dismiss', onTap: () => this.onDismiss() })
    }.padding({ left: 14, right: 8 }).height(58).width('100%').backgroundColor(palette(this.paletteId).surface)
  }

  build() {
    Column() {
      if (this.expanded) {
        this.header()
        Divider().color(palette(this.paletteId).line)
        Scroll() {
          Column({ space: 10 }) {
            if (this.info.description) {
              Text(this.info.description).fontColor(palette(this.paletteId).ink).fontSize(FONT.body)
                .width('100%').maxLines(4).textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            if (this.pending || this.running) {
              Flex({ wrap: FlexWrap.Wrap }) {
                if (this.pending) {
                  UiChip({ label: '查看授权请求', current: true, viewId: 'window_review', onTap: () => this.onReview() }).margin(4)
                }
                if (this.running) {
                  UiChip({ label: '停止本轮', viewId: 'window_stop_turn', onTap: () => this.onStop() }).margin(4)
                }
              }.width('100%')
            }
            CuaPreviewPanel({ connection: this.connection, sessionId: this.sessionId,
              running: this.running, shots: this.info.shots, scope: this.scope,
              frameHeight: Math.max(142, this.panelHeight() - 329),
              isCurrent: () => this.isCurrent(this.scope) })
          }.width('100%').padding(12).alignItems(HorizontalAlign.Start)
        }.width('100%').layoutWeight(1).align(Alignment.Top)
      } else {
        Row({ space: 6 }) {
          Circle().width(8).height(8).fill(this.pending ? palette(this.paletteId).error :
            this.running ? palette(this.paletteId).accentText : palette(this.paletteId).muted)
          Text(uiLabel(this.pending ? '待确认' : '电脑画面', this.uiLanguage)).fontSize(13).fontWeight(600)
            .fontColor(palette(this.paletteId).accentText).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.width('100%').height('100%').justifyContent(FlexAlign.Center)
          .accessibilityText(uiLabel('电脑画面', this.uiLanguage)).accessibilityLevel('yes').id('current_window')
          .gesture(GestureGroup(GestureMode.Exclusive,
            PanGesture({ distance: 6 }).onActionStart(() => this.startDrag())
              .onActionUpdate((event: GestureEvent) => this.drag(event)),
            TapGesture().onAction(() => this.onExpand())))
      }
    }.width(this.panelWidth()).height(this.panelHeight()).position({ x: this.left(), y: this.top() })
      .backgroundColor(this.expanded ? palette(this.paletteId).canvas : palette(this.paletteId).accentSoft)
      .borderRadius(this.expanded ? 20 : 22).clip(true)
      .border({ width: 1, color: palette(this.paletteId).accentLine })
      .shadow({ radius: 16, color: '#32000000', offsetY: 4 }).id('window_float')
  }
}
