import { UI_LANGUAGE, uiLabel } from '../services/UiLabels';
import { PALETTE_KEY, PANEL_BLUR_RADIUS, palette } from '../services/Appearance';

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

// Select 的按钮、弹层和选中项各自绘制，需要分别指定前景与背景。
export class SkinSelectStyle implements AttributeModifier<SelectAttribute> {
  private readonly paletteId: string;

  constructor(paletteId: string) {
    this.paletteId = paletteId;
  }

  applyNormalAttribute(select: SelectAttribute): void {
    const colors = palette(this.paletteId);
    select.fontColor(colors.ink).backgroundColor(colors.surface)
      .menuBackgroundColor(colors.surface).menuBackgroundBlurStyle(BlurStyle.NONE)
      .optionFontColor(colors.ink).optionBgColor(colors.surface)
      .selectedOptionFontColor(colors.onAccent).selectedOptionBgColor(colors.accent);
  }
}

// .mini-btn：高 32、圆角 9、左右 12、13sp；surface 底 + line 描边 + accentText 字。
// 选中（current）改用 accentSoft 底 + accentLine 描边。
// 1px 描边必须画在外层容器：内层 Button 同时设 border + borderRadius 时，外层 clip(true) 会在
// 四个圆角处把描边裁成「上边线 + 左右短线」的断框（真机验收发现的 ArkUI 渲染坑，见
// docs/harmonyos-ui-parity.md §4.5）；左右 padding 留在内层，保证整枚 chip 都是点击区。
@Component
export struct UiChip {
  @Prop literal: boolean = false;
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop label: string = '';
  @Prop viewId: string = '';
  @Prop isEnabled: boolean = true;
  @Prop current: boolean = false;
  onTap: () => void = () => {};

  build() {
    Column() {
      Button(this.literal ? this.label : uiLabel(this.label, this.uiLanguage))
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
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop label: string = '';
  @Prop viewId: string = '';
  @Prop isEnabled: boolean = true;
  onTap: () => void = () => {};

  build() {
    Button(uiLabel(this.label, this.uiLanguage))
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
  @Prop iconImage: string = '';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop symbol: string = '';
  @Prop label: string = '';
  @Prop viewId: string = '';
  @Prop isEnabled: boolean = true;
  onTap: () => void = () => {};

  build() {
    Column() {
      Button() {
        if (this.iconImage) {
          Image(this.iconImage)
            .width(20).height(20).objectFit(ImageFit.Contain).draggable(false)
        } else if (this.symbol !== '') {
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
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop title: string = '';
  @Prop viewId: string = '';

  build() {
    Text(uiLabel(this.title, this.uiLanguage))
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
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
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
        Text(uiLabel(this.title, this.uiLanguage))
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
        Text(uiLabel(this.subtitle, this.uiLanguage))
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
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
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
          Text(uiLabel(this.label, this.uiLanguage))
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
  @Prop literal: boolean = false;
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop title: string = '';
  @Prop viewId: string = '';

  build() {
    Text(this.literal ? this.title : uiLabel(this.title, this.uiLanguage))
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
// translucent = true 把底色从实色 surface 换成 77% 的 panelGlass，并用 backdropBlur 只模糊背景
// （真机的 backgroundBlurStyle 是接近不透明的材料层，会盖住半透明底色、透不出立绘，故面板不用它）；
// 圆角/描边/裁切/行全部不变，默认 false，既有调用方零改动。模糊半径集中在 Appearance.PANEL_BLUR_RADIUS。
// 行分隔线/描边仍用不透明 line，不跟着变淡。
// 【磨砂回退开关】想整体回到实色：删掉下列页面调用处的 `translucent: true` 即可（顺序无关）——
//   更多页三组（Index.moreEntry）；AppAboutPage、CacheCleanupPage、ConnectionStatusPage、
//   UsageStatsPage、InsightsPage、ModelProvidersPage、PluginCenterPage、CommunityPage、
//   AppearancePage 的 UiGroup；会话首页会话列表、文件页文件列表（两处自绘 List）直接复用
//   panelGlass + backdropBlur(PANEL_BLUR_RADIUS)，回退时把该行底色调回 surface 并去掉 blur 属性。
// 刻意保持实色：对话页助手消息卡（长文可读性优先）、输入卡/顶栏/dock（固定高度 chrome，仍用原
// backgroundBlurStyle + glass）、UiSheet 内容（已是 bg2 半透明）、连接首屏/通知设置/会话队列等
// 表单密集页；会话搜索页的结果列表不是 UiGroup（`List` 自绘，且属密集检索结果），本轮也保持实色。
@Component
export struct UiGroup {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop viewId: string = '';
  @Prop translucent: boolean = false;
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
    .backgroundColor(this.translucent ? palette(this.paletteId).panelGlass : palette(this.paletteId).surface)
    .backdropBlur(this.translucent ? PANEL_BLUR_RADIUS : 0)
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
// titleLines/titleBreakAll 默认保持单行省略；文件页用它把长文件名/路径放宽到 2–4 行并按字符断行。
@Component
export struct UiRow {
  @Prop iconImage: string = '';
  @Prop literal: boolean = false;
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop controlId: string = '';
  @Prop title: string = '';
  @Prop description: string = '';
  @Prop symbol: string = '';
  @Prop symbolSize: number = 20;
  @Prop rawfile: string = '';
  @Prop first: boolean = true;
  @Prop isEnabled: boolean = true;
  @Prop titleLines: number = 1;
  @Prop titleBreakAll: boolean = false;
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
      if (this.symbol !== '' || this.rawfile !== '' || this.iconImage !== '') {
        Column() {
          if (this.iconImage) {
            Image(this.iconImage)
              .width(22).height(22).objectFit(ImageFit.Contain).draggable(false)
          } else if (this.rawfile !== '') {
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
        Text(this.literal ? this.title : uiLabel(this.title, this.uiLanguage))
          .fontSize(15)
          .fontWeight(600)
          .fontColor(this.titleColor())
          .maxLines(this.titleLines)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .wordBreak(this.titleBreakAll ? WordBreak.BREAK_ALL : WordBreak.BREAK_WORD)
          .width('100%')
        if (this.description !== '') {
          Text(this.literal ? this.description : uiLabel(this.description, this.uiLanguage))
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
    .accessibilityText(this.literal ? this.title : uiLabel(this.title, this.uiLanguage))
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

// v8 底部 sheet（docs/harmonyos-ui-parity.md §2.1）：全屏 overlay 遮罩 + 贴底容器
// （上圆角 20、bg2 底、顶部 1px line、阴影、底部安全区）+ 38×4 把手 + 标题行
// （15/600 ink + 34×34 关闭 icon）。内容由调用方用 BuilderParam 提供。
// 高度自适应：heightMode 'max62' 上限 62%，'auto' 沿用 .sheet 的 72vh 上限；容器不写 height('100%')。
// 显示/隐藏：调用方按条件挂载即可（isOpen 默认 true，也支持显式收起）；遮罩与容器各带 200ms 过渡。
// 浮层沿用所在页面的键盘避让模式，避免 expandSafeArea(KEYBOARD) 让内容伸入键盘区域。
@Component
export struct UiSheet {
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop viewId: string = '';
  @Prop title: string = '';
  @Prop isOpen: boolean = true;
  @Prop heightMode: string = 'auto';
  @Prop closeControlId: string = '';
  @Prop closeEnabled: boolean = true;
  @Prop maskLabel: string = '关闭';
  @Prop closeLabel: string = '关闭';
  onClose: () => void = () => {};
  @BuilderParam content: () => void = this.defaultContent;

  @Builder
  private defaultContent() {
    Row().width(0).height(0)
  }

  build() {
    if (this.isOpen) {
      Stack({ alignContent: Alignment.Bottom }) {
        // 遮罩：整页 overlay，拦截点击并关闭。与容器分开两个根节点，各自带 200ms 过渡。
        Column()
          .width('100%')
          .height('100%')
          .backgroundColor(palette(this.paletteId).overlay)
          .hitTestBehavior(HitTestMode.Block)
          .accessibilityText(this.maskLabel)
          .transition(TransitionEffect.OPACITY.animation({ duration: 200, curve: Curve.EaseOut }))
          .onClick(() => this.onClose())
        Column() {
          Row()
            .width(38)
            .height(4)
            .borderRadius(2)
            .backgroundColor(palette(this.paletteId).line)
            .margin({ top: 8, bottom: 2 })
          Row({ space: 8 }) {
            Text(uiLabel(this.title, this.uiLanguage))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(palette(this.paletteId).ink)
              .layoutWeight(1)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            UiIconButton({ symbol: 'xmark', viewId: this.viewId + '_close', isEnabled: this.closeEnabled,
              onTap: () => this.onClose() })
              .id(this.closeControlId !== '' ? this.closeControlId : this.viewId + '_close')
              .accessibilityText(this.closeLabel)
          }
          .width('100%')
          .padding({ left: 16, right: 10, bottom: 2 })
          .alignItems(VerticalAlign.Center)
          this.content()
        }
        .width('100%')
        .constraintSize({ maxHeight: this.heightMode === 'max62' ? '62%' : '72%' })
        .backgroundColor(palette(this.paletteId).bg2)
        .borderRadius({ topLeft: 20, topRight: 20 })
        .border({ width: { left: 1, right: 1, top: 1 }, color: palette(this.paletteId).line })
        // clip 只裁子节点（首行按压态不会溢出顶部圆角），自身阴影照常绘制。
        .clip(true)
        .shadow({ radius: 18, color: palette(this.paletteId).shadow, offsetX: 0, offsetY: -4 })
        // 底部安全区：sheet 贴底时给手势条/导航条留出余量。
        .padding({ bottom: 20 })
        .transition(TransitionEffect.translate({ y: 320 }).combine(TransitionEffect.OPACITY)
          .animation({ duration: 200, curve: Curve.EaseOut }))
        .id(this.viewId)
      }
      .width('100%')
      .height('100%')
    }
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
      UiSheet({ viewId: 'gallery_sheet', title: '底部面板', heightMode: 'max62',
        closeControlId: 'gallery_sheet_close', maskLabel: '关闭面板', closeLabel: '关闭面板',
        onClose: () => { this.filter = 'all'; } }) {
        Text('sheet 内容').fontSize(13).fontColor(palette(this.paletteId).ink)
          .padding({ left: 16, right: 16, top: 8, bottom: 8 })
      }
    }
    .width('100%')
    .padding(14)
    .id('ui_kit_gallery')
  }
}
