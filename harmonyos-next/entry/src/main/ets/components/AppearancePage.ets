import { common } from '@kit.AbilityKit';
import { PALETTE_KEY, SKINS, SPACE, Skin, findSkin, palette, skinFinish } from '../services/Appearance';
import { computeLayoutMetrics, normalizeFontScale } from '../services/AdaptiveLayout';
import type { LayoutMetrics } from '../services/AdaptiveLayout';
import { CustomSkinShelf } from './CustomSkinShelf';
import { SkinBackdrop } from './SkinBackdrop';
import { UiChip, UiGroup, UiGroupHead, UiIconButton, UiPageHead, UiPrimaryButton, UiSheet } from './UiKit';

// 外观与皮肤：14 套皮肤的即时预览与切换入口。选择结果由 Index 写入 AppStorage 与 preferences。
// 版式对齐 Android 新版「页面标题 + 分组标题 + 一张圆角容器 + 行」（docs/harmonyos-ui-parity.md §4.3）。
// 每行右侧另有「预览」chip：打开一个 UiSheet 看立绘大图与配色，不影响点行直接切换皮肤。
@Component
export struct AppearancePage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @State private previewId: string = '';
  // 预览 sheet 的舞台/滚动上限按窗口高度与字体缩放收口，矮屏横屏不会把底部按钮裁掉。
  @State private viewportWidth: number = 0;
  @State private viewportHeight: number = 0;
  @State private fontScale: number = 1;
  onExit: () => void = () => {};
  onSelect: (id: string) => void = () => {};

  private metrics(): LayoutMetrics {
    return computeLayoutMetrics(this.viewportWidth, this.viewportHeight, this.fontScale);
  }

  private readFontScale(): number {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    return normalizeFontScale(context?.config.fontSizeScale);
  }

  private syncViewport(width?: number, height?: number): void {
    if (typeof width === 'number' && Number.isFinite(width) && width > 0) this.viewportWidth = width;
    if (typeof height === 'number' && Number.isFinite(height) && height > 0) this.viewportHeight = height;
    this.fontScale = this.readFontScale();
  }

  private skinArt(skin: Skin): string {
    const finish = skinFinish(skin.id);
    return finish?.wallpaper ?? finish?.lineArt ?? skin.art ?? '';
  }

  // 预览面板当前展示的皮肤：previewId 只由本页写入（取自 skin.id），异常值回退列表首项。
  private previewSkin(): Skin {
    const found = findSkin(this.previewId);
    return found !== undefined ? found : SKINS[0];
  }

  private previewArt(): string {
    return this.skinArt(this.previewSkin());
  }

  private swatches(skin: Skin): string[] {
    return [skin.canvas, skin.surface, skin.accent, skin.ink];
  }

  private selectedLabel(): string {
    for (const skin of SKINS) {
      if (skin.id === this.paletteId) return skin.label;
    }
    return findSkin(this.paletteId)?.label ?? '默认深空';
  }

  @Builder
  private header() {
    Row({ space: 10 }) {
      UiIconButton({ label: '←', viewId: 'appearance_back', onTap: this.onExit }).id('close_appearance')
      Column() {
        UiPageHead({ title: '外观与皮肤', viewId: 'appearance' })
        Text('当前：' + this.selectedLabel()).id('appearance_current').fontSize(12)
          .fontColor(palette(this.paletteId).muted).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.width('100%').alignItems(VerticalAlign.Center)
  }

  // 缩略图：44×56 竖向 Contain + 居中，不再用 42×42 Cover 把长条立绘裁成中间一条；
  // 底色 panel2、圆角 10。没有立绘的皮肤用名称首字占位，保证所有行的左缘对齐。
  @Builder
  private skinThumb(skin: Skin) {
    Column() {
      if (this.skinArt(skin) !== '') {
        Image($rawfile('skins/' + this.skinArt(skin)))
          .width('100%')
          .height('100%')
          .objectFit(ImageFit.Contain)
          .opacity(0.95)
      } else {
        Text(skin.label.charAt(0))
          .fontSize(16)
          .fontWeight(600)
          .fontColor(palette(this.paletteId).accentText)
      }
    }
    .width(44)
    .height(56)
    .backgroundColor(palette(this.paletteId).panel2)
    .borderRadius(10)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .accessibilityLevel('no')
  }

  // 皮肤行：保留立绘、色板、预览入口与选中勾，去掉每行单独的大卡片，改为一张容器内的分隔行。
  @Builder
  private skinRow(skin: Skin, index: number) {
    Row({ space: 12 }) {
      this.skinThumb(skin)
      Column({ space: 5 }) {
        Row({ space: 6 }) {
          Text(skin.label).fontSize(15).fontWeight(600)
            .fontColor(this.paletteId === skin.id ? palette(this.paletteId).accentText : palette(this.paletteId).ink)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(skin.dark ? '深色' : '浅色').fontSize(11).fontColor(palette(this.paletteId).muted)
            .padding({ left: 6, right: 6, top: 1, bottom: 1 }).borderRadius(6)
            .backgroundColor(palette(this.paletteId).panel2)
        }.width('100%')
        Row({ space: 4 }) {
          ForEach(this.swatches(skin), (color: string, swatch: number) => {
            Row().width(14).height(14).borderRadius(7).backgroundColor(color)
              .border({ width: 1, color: palette(this.paletteId).line })
          }, (color: string, swatch: number) => swatch + ':' + color)
          Text(skin.id).fontSize(11).fontColor(palette(this.paletteId).muted).margin({ left: 4 })
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.width('100%')
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      // 预览入口：32 高 chip，放在 ›/✓ 之前。onClick 不冒泡，chip 自己优先响应，
      // 所以点它只开预览面板，不触发行切换（行点击仍走 onSelect(skin.id)）。
      UiChip({ label: '预览', viewId: 'preview_' + skin.id, onTap: () => { this.previewId = skin.id; } })
        .id('appearance_preview_' + skin.id)
      Text(this.paletteId === skin.id ? '✓' : '›').fontSize(this.paletteId === skin.id ? 18 : 19)
        .fontColor(this.paletteId === skin.id ? palette(this.paletteId).accentText : palette(this.paletteId).muted)
    }.width('100%').constraintSize({ minHeight: 64 })
      .padding({ left: 14, right: 14, top: 10, bottom: 10 })
      .alignItems(VerticalAlign.Center)
      .backgroundColor(this.paletteId === skin.id ? palette(this.paletteId).accentSoft : Color.Transparent)
      .border({ width: { top: index === 0 ? 0 : 1 }, color: palette(this.paletteId).line })
      .id('appearance_skin_' + skin.id)
      .accessibilityText(skin.label)
      .accessibilitySelected(this.paletteId === skin.id)
      .clickEffect({ level: ClickEffectLevel.LIGHT })
      .onClick(() => this.onSelect(skin.id))
  }

  // —— 可展开预览（UiSheet）——
  // 大图舞台：ImageFit.Contain 不裁切（长条立绘整身可见，两侧留 panel2 底）；
  // 没有立绘的皮肤换成 4 个色块 + 名称的占位。容器 panel2 + 圆角 14 + 1px line。
  @Builder
  private previewStage() {
    Column() {
      if (this.previewArt() !== '') {
        Image($rawfile('skins/' + this.previewArt()))
          .width('100%')
          .height(280)
          .constraintSize({ maxHeight: this.metrics().previewStageHeight })
          .objectFit(ImageFit.Contain)
          .accessibilityText(this.previewSkin().label + ' 立绘预览')
      } else {
        Column({ space: 10 }) {
          Row({ space: 8 }) {
            ForEach(this.swatches(this.previewSkin()), (color: string, swatch: number) => {
              Row()
                .width(36)
                .height(36)
                .borderRadius(10)
                .backgroundColor(color)
                .border({ width: 1, color: palette(this.paletteId).line })
            }, (color: string, swatch: number) => 'stage' + swatch + ':' + color)
          }
          Text(this.previewSkin().label)
            .fontSize(15)
            .fontWeight(600)
            .fontColor(palette(this.paletteId).ink)
          Text('这套皮肤没有立绘素材，以配色预览')
            .fontSize(11)
            .fontColor(palette(this.paletteId).muted)
        }
        .width('100%')
        .height(280)
        .constraintSize({ maxHeight: this.metrics().previewStageHeight })
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
      }
    }
    .width('100%')
    .padding(8)
    .backgroundColor(palette(this.paletteId).panel2)
    .border({ width: 1, color: palette(this.paletteId).line })
    .borderRadius(14)
    .clip(true)
  }

  // 信息行：深色/浅色 tag + 4 个 16–18 圆点色板 + 皮肤 id（11 muted，右对齐）。
  @Builder
  private previewInfo() {
    Row({ space: 8 }) {
      Text(this.previewSkin().dark ? '深色' : '浅色')
        .fontSize(11)
        .fontColor(palette(this.paletteId).muted)
        .padding({ left: 6, right: 6, top: 1, bottom: 1 })
        .borderRadius(6)
        .backgroundColor(palette(this.paletteId).panel2)
      Row({ space: 4 }) {
        ForEach(this.swatches(this.previewSkin()), (color: string, swatch: number) => {
          Row()
            .width(17)
            .height(17)
            .borderRadius(9)
            .backgroundColor(color)
            .border({ width: 1, color: palette(this.paletteId).line })
        }, (color: string, swatch: number) => 'info' + swatch + ':' + color)
      }
      Text(this.previewSkin().id)
        .fontSize(11)
        .fontColor(palette(this.paletteId).muted)
        .layoutWeight(1)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .textAlign(TextAlign.End)
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
  }

  // 预览面板：遮罩 + 贴底容器 + 把手 + 标题 + 关闭全部交给 UiSheet（上限 62%，不占整页）。
  // 打开/关闭只改 previewId，不改当前皮肤；「使用此皮肤」才回调 onSelect 并收起。
  @Builder
  private previewSheet() {
    UiSheet({ viewId: 'appearance_preview', title: this.previewSkin().label + ' · 预览', heightMode: 'max62',
      closeControlId: 'appearance_preview_sheet_close', maskLabel: '关闭皮肤预览', closeLabel: '关闭皮肤预览',
      onClose: () => { this.previewId = ''; } }) {
      Column({ space: 10 }) {
        // 大图 + 信息行套一层 Scroll 并加上限兜底：极窄/极矮屏上大图可滚，底部按钮始终可见。
        Scroll() {
          Column({ space: 10 }) {
            this.previewStage()
            this.previewInfo()
          }.width('100%').alignItems(HorizontalAlign.Start)
        }
        .width('100%')
        .constraintSize({ maxHeight: this.metrics().previewScrollLimit })
        .align(Alignment.Top)
        .scrollBar(BarState.Off)
        // 次操作「取消」是 32 高 chip，主操作是满宽主按钮；当前已选中时变「当前使用中」并禁用。
        Row({ space: SPACE.sm }) {
          UiChip({ label: '取消', viewId: 'preview_cancel', onTap: () => { this.previewId = ''; } })
            .id('appearance_preview_close')
          UiPrimaryButton({
            label: this.paletteId === this.previewSkin().id ? '当前使用中' : '使用此皮肤',
            viewId: 'use_' + this.previewSkin().id,
            isEnabled: this.paletteId !== this.previewSkin().id,
            onTap: () => {
              const id = this.previewSkin().id;
              this.onSelect(id);
              this.previewId = '';
            }
          }).id('appearance_use_' + this.previewSkin().id).layoutWeight(1)
        }.width('100%').alignItems(VerticalAlign.Center)
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: SPACE.xl, right: SPACE.xl, bottom: SPACE.sm })
    }
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      SkinBackdrop({ skinId: this.paletteId, artworkLevel: 'panel' })
      Column({ space: 12 }) {
        this.header()
        Text('切换后立即生效并保存在本机。背景、导航、会话卡片与输入区会跟随皮肤变化。')
          .fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
        Scroll() {
          Column({ space: 14 }) {
            CustomSkinShelf({ onSelect: this.onSelect })
            UiGroupHead({ title: '皮肤 · ' + SKINS.length + ' 套', viewId: 'appearance_skins' })
            UiGroup({ viewId: 'appearance_skins', translucent: true }) {
              ForEach(SKINS, (skin: Skin, index: number) => {
                this.skinRow(skin, index)
              }, (skin: Skin) => skin.id)
            }
            Text('皮肤素材与 Android 版同源，均由仓库 public/skins 的立绘裁切而来；每行右侧「预览」可放大查看立绘与配色。')
              .fontSize(11).fontColor(palette(this.paletteId).textDisabled).width('100%')
          }.width('100%').padding({ bottom: 24 }).alignItems(HorizontalAlign.Start)
        }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
      }.width('100%').height('100%').padding(this.metrics().pagePadding)
        .constraintSize({ maxWidth: this.metrics().contentMaxWidth }).alignItems(HorizontalAlign.Start)
      // 预览面板与页面同层（覆盖整页），由 previewId 控制挂载；关掉后不留空容器。
      if (this.previewId !== '') this.previewSheet()
    }.width('100%').height('100%').id('appearance_page')
      .onSizeChange((_previous: SizeOptions, current: SizeOptions) => {
        this.syncViewport(Number(current.width), Number(current.height));
      })
  }
}
