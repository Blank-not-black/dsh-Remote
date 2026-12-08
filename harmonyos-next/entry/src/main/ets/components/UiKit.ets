import { PALETTE_KEY, palette } from '../services/Appearance';

// 与 Web 端一一对应的基础件（docs/harmonyos-ui-parity.md 第 2 节）。
// 约定：
// - 颜色只经 palette(this.paletteId) 取皮肤令牌，颜色值不写死 hex；
// - 尺寸与 Web CSS 对齐（1px ≈ 1vp），同一组数值也登记在 Appearance 的
//   CONTROL_HEIGHT / FONT / SPACE / APP_RADIUS_DEFAULT 里，页面重排时两边保持一致；
// - 只依赖系统 ArkUI 与本仓 Appearance，不引入任何第三方库；
// - 每个组件用稳定 id 前缀 + 调用方 viewId 拼接，便于 uitest 命中。
// - ArkUI 的 CustomComponent 已占用 enabled / onClick 作为通用属性方法，成员同名会报
//   “Property 'enabled' ... is not assignable to the same property in base type 'CustomComponent'”，
//   因此组件的启用态用 isEnabled、点击回调用 onTap（语义分别对应 enabled / onClick）。

function viewId(prefix: string, id: string): string {
  return id === '' ? prefix : prefix + '_' + id;
}

// .mini-btn：高 32、圆角 9、左右 12、13sp；surface 底 + line 描边 + accentText 字。
// 选中（current）改用 accentSoft 底 + accentLine 描边。
// 1px 描边必须画在外层容器：内层 Button 同时设 border + borderRadius 时，外层 clip(true) 会在
// 四个圆角处把描边裁成「上边线 + 左右短线」的断框（真机验收发现的 ArkUI 渲染坑，见
// docs/harmonyos-ui-parity.md §4.5）；左右 padding 留在内层，保证整枚 chip 都是点击区。
@Component
export struct UiChip {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop label: string = '';
  @Prop viewId: string = '';
  @Prop isEnabled: boolean = true;
  @Prop current: boolean = false;
  onTap: () => void = () => {};

  build() {
    Column() {
      Button(this.label)
        .type(ButtonType.Normal)
        .height('100%')
        .padding({ left: 12, right: 12 })
        .backgroundColor(Color.Transparent)
        .fontSize(13)
        .fontWeight(FontWeight.Medium)
        .fontColor(palette(this.paletteId).accentText)
        .enabled(this.isEnabled)
        .id(viewId('ui_chip', this.viewId))
        .onClick(() => this.onTap())
    }
    .height(32)
    .backgroundColor(this.current ? palette(this.paletteId).accentSoft : palette(this.paletteId).surface)
    .border({ width: 1, color: this.current ? palette(this.paletteId).accentLine : palette(this.paletteId).line })
    .borderRadius(9)
    .clip(true)
    .opacity(this.isEnabled ? 1 : 0.45)
  }
}

// .btn.primary：高 44、圆角 12、15sp 600、accent 底 + onAccent 字。
@Component
export struct UiPrimaryButton {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop label: string = '';
  @Prop viewId: string = '';
  @Prop isEnabled: boolean = true;
  onTap: () => void = () => {};

  build() {
    Button(this.label)
      .type(ButtonType.Normal)
      .height(44)
      .padding({ left: 14, right: 14 })
      .borderRadius(12)
      .fontSize(15)
      .fontWeight(600)
      .fontColor(palette(this.paletteId).onAccent)
      .backgroundColor(palette(this.paletteId).accent)
      .enabled(this.isEnabled)
      .opacity(this.isEnabled ? 1 : 0.45)
      .id(viewId('ui_primary', this.viewId))
      .onClick(() => this.onTap())
  }
}

// .icon-btn：34×34、圆角 10、surface 底 + line 描边、accentText 图标/文字。
// 描边、底色、圆角与裁切同样放在外层容器，内层 Button 透明无边框（同上，避免圆角处断框）。
@Component
export struct UiIconButton {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop symbol: string = '';
  @Prop label: string = '';
  @Prop viewId: string = '';
  @Prop isEnabled: boolean = true;
  onTap: () => void = () => {};

  build() {
    Column() {
      Button() {
        if (this.symbol !== '') {
          SymbolGlyph($r('sys.symbol.' + this.symbol))
            .fontSize(18)
            .fontColor([palette(this.paletteId).accentText])
        } else {
          Text(this.label)
            .fontSize(15)
            .fontColor(palette(this.paletteId).accentText)
        }
      }
      .type(ButtonType.Normal)
      .width('100%')
      .height('100%')
      .padding(0)
      .backgroundColor(Color.Transparent)
      .enabled(this.isEnabled)
      .id(viewId('ui_icon', this.viewId))
      .onClick(() => this.onTap())
    }
    .width(34)
    .height(34)
    .backgroundColor(palette(this.paletteId).surface)
    .border({ width: 1, color: palette(this.paletteId).line })
    .borderRadius(10)
    .clip(true)
    .opacity(this.isEnabled ? 1 : 0.45)
  }
}

// .session-card / .card：surface 底 + 1px line、圆角 palette.radius、padding 12×13。
@Component
export struct UiCard {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop viewId: string = '';
  @BuilderParam content: () => void = this.defaultContent;

  @Builder
  private defaultContent() {
    Row().width(0).height(0)
  }

  build() {
    Column() {
      this.content()
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 13, right: 13, top: 12, bottom: 12 })
    .borderRadius(palette(this.paletteId).radius)
    .backgroundColor(palette(this.paletteId).surface)
    .border({ width: 1, color: palette(this.paletteId).line })
    .id(viewId('ui_card', this.viewId))
  }
}

// .section-head：13sp、700、muted、letterSpacing 1、margin 14 2 8。
@Component
export struct UiSectionHead {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop title: string = '';
  @Prop viewId: string = '';

  build() {
    Text(this.title)
      .fontSize(13)
      .fontWeight(700)
      .fontColor(palette(this.paletteId).muted)
      .letterSpacing(1)
      .maxLines(1)
      .textOverflow({ overflow: TextOverflow.Ellipsis })
      .margin({ left: 2, right: 2, top: 14, bottom: 8 })
      .id(viewId('ui_section', this.viewId))
  }
}

// .stat：数值 21/700（tone/valueColor 可着色）、标签 11 muted、surface + line + radius、padding 10×12。
@Component
export struct UiStatCard {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop value: string = '';
  @Prop label: string = '';
  @Prop tone: string = '';
  @Prop valueColor: string = '';
  @Prop viewId: string = '';

  private toneColor(): ResourceColor {
    if (this.valueColor !== '') return this.valueColor;
    if (this.tone === 'running') return palette(this.paletteId).warning;
    if (this.tone === 'pending') return palette(this.paletteId).accentText;
    if (this.tone === 'info') return palette(this.paletteId).info;
    return palette(this.paletteId).ink;
  }

  build() {
    Column({ space: 2 }) {
      Text(this.value)
        .fontSize(21)
        .fontWeight(700)
        .fontColor(this.toneColor())
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Text(this.label)
        .fontSize(11)
        .fontColor(palette(this.paletteId).muted)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .borderRadius(palette(this.paletteId).radius)
    .backgroundColor(palette(this.paletteId).surface)
    .border({ width: 1, color: palette(this.paletteId).line })
    .id(viewId('ui_stat', this.viewId))
  }
}

// .mobile-page-head：标题 24/700 单行 + 右侧操作（actions）+ 可选副标题（默认 12 muted，可按页覆盖）。
@Component
export struct UiPageHead {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop title: string = '';
  @Prop subtitle: string = '';
  @Prop subtitleSize: number = 12;
  @Prop viewId: string = '';
  @BuilderParam actions: () => void = this.defaultActions;

  @Builder
  private defaultActions() {
    Row().width(0).height(0)
  }

  build() {
    Column({ space: 4 }) {
      Row({ space: 8 }) {
        Text(this.title)
          .fontSize(24)
          .fontWeight(700)
          .fontColor(palette(this.paletteId).ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        this.actions()
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      if (this.subtitle !== '') {
        Text(this.subtitle)
          .fontSize(this.subtitleSize)
          .fontColor(palette(this.paletteId).muted)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .id(viewId('ui_page_head', this.viewId))
  }
}

// .conn-badge：连接状态胶囊，高 44、圆角 999、12.5sp；on=success、off=warning、其余 muted。
// 底色/描边/胶囊圆角/裁切放外层，内层 Button 透明无边框（同 UiChip，避免圆角处断框）。
@Component
export struct UiPill {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop status: string = 'unknown';
  @Prop label: string = '';
  @Prop viewId: string = '';
  onTap: () => void = () => {};

  private tone(): ResourceColor {
    if (this.status === 'on') return palette(this.paletteId).success;
    if (this.status === 'off') return palette(this.paletteId).warning;
    return palette(this.paletteId).muted;
  }

  private toneSoft(): ResourceColor {
    if (this.status === 'on') return palette(this.paletteId).successSoft;
    if (this.status === 'off') return palette(this.paletteId).warningSoft;
    return palette(this.paletteId).surface;
  }

  private toneLine(): ResourceColor {
    if (this.status === 'on') return palette(this.paletteId).successLine;
    if (this.status === 'off') return palette(this.paletteId).warningLine;
    return palette(this.paletteId).line;
  }

  build() {
    Column() {
      Button() {
        Row({ space: 6 }) {
          Row()
            .width(7)
            .height(7)
            .borderRadius(4)
            .backgroundColor(this.tone())
          Text(this.label)
            .fontSize(12.5)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.tone())
            .maxLines(1)
        }
      }
      .type(ButtonType.Normal)
      .height('100%')
      .padding({ left: 14, right: 14 })
      .backgroundColor(Color.Transparent)
      .id(viewId('ui_pill', this.viewId))
      .onClick(() => this.onTap())
    }
    .height(44)
    .backgroundColor(this.toneSoft())
    .border({ width: 1, color: this.toneLine() })
    .borderRadius(999)
    .clip(true)
  }
}

// 分组标题（Android 新版「分组 + 行」的组名）：13sp/500 muted，在容器上方留 6。
@Component
export struct UiGroupHead {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop title: string = '';
  @Prop viewId: string = '';

  build() {
    Text(this.title)
      .fontSize(13)
      .fontWeight(FontWeight.Medium)
      .fontColor(palette(this.paletteId).muted)
      .maxLines(1)
      .textOverflow({ overflow: TextOverflow.Ellipsis })
      .margin({ left: 2, right: 2, bottom: 6 })
      .id(viewId('ui_group_head', this.viewId))
  }
}

// 分组容器（Android 新版：一张 surface + line + 圆角 16 的卡，内部若干 UiRow）。
// 行间分隔线由 UiRow 自己画（首行用 first: true 跳过），容器 clip 让按压态与圆角对齐。
@Component
export struct UiGroup {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop viewId: string = '';
  @BuilderParam content: () => void = this.defaultContent;

  @Builder
  private defaultContent() {
    Row().width(0).height(0)
  }

  build() {
    Column() {
      this.content()
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .borderRadius(16)
    .backgroundColor(palette(this.paletteId).surface)
    .border({ width: 1, color: palette(this.paletteId).line })
    .clip(true)
    .id(viewId('ui_group', this.viewId))
  }
}

// 设置/更多页的行（Android 新版 `.setting-row`）：
// 36×36 圆角图标块（accentSoft + accentText 的 SymbolGlyph，或 rawfile 图片）
// + 15sp/600 标题 + 可选 12sp muted 描述（最多两行）+ 尾部 ›（可替换）；
// 行高约 56–60，按压 panel2，禁用时文字 textDisabled 且不可点。
// symbolSize 默认沿用设置页的 20，底部 sheet 等入口行可放大到 24。
@Component
export struct UiRow {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop controlId: string = '';
  @Prop title: string = '';
  @Prop description: string = '';
  @Prop symbol: string = '';
  @Prop symbolSize: number = 20;
  @Prop rawfile: string = '';
  @Prop first: boolean = true;
  @Prop isEnabled: boolean = true;
  @State private pressed: boolean = false;
  onTap: () => void = () => {};
  @BuilderParam trailing: () => void = this.defaultTrailing;

  @Builder
  private defaultTrailing() {
    Text('›')
      .fontSize(19)
      .fontColor(this.isEnabled ? palette(this.paletteId).muted : palette(this.paletteId).textDisabled)
      .maxLines(1)
  }

  private iconColor(): ResourceColor {
    return this.isEnabled ? palette(this.paletteId).accentText : palette(this.paletteId).textDisabled;
  }

  private titleColor(): ResourceColor {
    return this.isEnabled ? palette(this.paletteId).ink : palette(this.paletteId).textDisabled;
  }

  private descriptionColor(): ResourceColor {
    return this.isEnabled ? palette(this.paletteId).muted : palette(this.paletteId).textDisabled;
  }

  build() {
    Row({ space: 12 }) {
      if (this.symbol !== '' || this.rawfile !== '') {
        Column() {
          if (this.rawfile !== '') {
            Image($rawfile(this.rawfile))
              .width(20)
              .height(20)
              .objectFit(ImageFit.Contain)
          } else {
            SymbolGlyph($r('sys.symbol.' + this.symbol))
              .fontSize(this.symbolSize)
              .fontColor([this.iconColor()])
          }
        }
        .width(36)
        .height(36)
        .borderRadius(10)
        .backgroundColor(palette(this.paletteId).accentSoft)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
        .opacity(this.isEnabled ? 1 : 0.6)
      }
      Column({ space: 2 }) {
        Text(this.title)
          .fontSize(15)
          .fontWeight(600)
          .fontColor(this.titleColor())
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
        if (this.description !== '') {
          Text(this.description)
            .fontSize(12)
            .fontColor(this.descriptionColor())
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      this.trailing()
    }
    .width('100%')
    .constraintSize({ minHeight: 56 })
    .padding({ left: 14, right: 14, top: 12, bottom: 12 })
    .alignItems(VerticalAlign.Center)
    .backgroundColor(this.pressed && this.isEnabled ? palette(this.paletteId).panel2 : Color.Transparent)
    .border({ width: { top: this.first ? 0 : 1 }, color: palette(this.paletteId).line })
    .id(this.controlId)
    .enabled(this.isEnabled)
    .accessibilityText(this.title)
    .clickEffect({ level: ClickEffectLevel.LIGHT })
    .onTouch((event: TouchEvent) => {
      if (!this.isEnabled) return;
      if (event.type === TouchType.Down) this.pressed = true;
      else if (event.type === TouchType.Up || event.type === TouchType.Cancel) this.pressed = false;
    })
    .onClick(() => {
      if (this.isEnabled) this.onTap();
    })
  }
}

// 编译自检：本文件尚未被页面引用时，也保证所有组件参与 ArkTS 编译与类型检查。
// 页面重排阶段直接复用上面的组件；本示例不属于页面，不接入 Index.ets。
@Component
export struct UiKitGallery {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @State private filter: string = 'all';

  build() {
    Column({ space: 12 }) {
      UiPageHead({ title: 'UI Kit', subtitle: '与 Web 对齐的基础组件', viewId: 'gallery' }) {
        UiIconButton({ symbol: 'xmark', viewId: 'gallery_close' })
      }
      UiSectionHead({ title: '基础件', viewId: 'gallery_section' })
      Row({ space: 8 }) {
        UiChip({ label: '全部', viewId: 'gallery_all', current: true, onTap: () => { this.filter = 'all'; } })
        UiChip({ label: '未读', viewId: 'gallery_unread', onTap: () => { this.filter = 'unread'; } })
      }
      UiCard({ viewId: 'gallery_card' }) {
        UiStatCard({ value: '3', label: '运行中', tone: 'running', viewId: 'gallery_stat' })
      }
      UiPrimaryButton({ label: '新建会话', viewId: 'gallery_primary' })
      UiPill({ status: 'on', label: '已连接', viewId: 'gallery_pill' })
      UiGroupHead({ title: '设置', viewId: 'gallery_group_head' })
      UiGroup({ viewId: 'gallery_group' }) {
        UiRow({ controlId: 'gallery_row', title: '通知与后台', description: '通知授权、离线推送与峰谷提醒',
          symbol: 'bell', first: true })
        UiRow({ controlId: 'gallery_row_2', title: '外观与皮肤', description: '14 套皮肤与磨砂',
          symbol: 'paintbrush', first: false })
      }
    }
    .width('100%')
    .padding(14)
    .id('ui_kit_gallery')
  }
}
