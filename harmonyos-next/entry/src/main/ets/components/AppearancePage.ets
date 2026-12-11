import { PALETTE_KEY, SKINS, Skin, palette, skinFinish } from '../services/Appearance';
import { SkinBackdrop } from './SkinBackdrop';
import { UiGroup, UiGroupHead, UiIconButton, UiPageHead } from './UiKit';

// 外观与皮肤：14 套皮肤的即时预览与切换入口。选择结果由 Index 写入 AppStorage 与 preferences。
// 版式对齐 Android 新版「页面标题 + 分组标题 + 一张圆角容器 + 行」（docs/harmonyos-ui-parity.md §4.3）。
@Component
export struct AppearancePage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  onExit: () => void = () => {};
  onSelect: (id: string) => void = () => {};

  private skinArt(skin: Skin): string {
    const finish = skinFinish(skin.id);
    return finish?.wallpaper ?? finish?.lineArt ?? skin.art ?? '';
  }

  private swatches(skin: Skin): string[] {
    return [skin.canvas, skin.surface, skin.accent, skin.ink];
  }

  private selectedLabel(): string {
    for (const skin of SKINS) {
      if (skin.id === this.paletteId) return skin.label;
    }
    return '默认深空';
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

  // 皮肤行：保留立绘、色板与选中勾，去掉每行单独的大卡片，改为一张容器内的分隔行。
  @Builder
  private skinRow(skin: Skin, index: number) {
    Row({ space: 12 }) {
      if (this.skinArt(skin)) {
        Image($rawfile('skins/' + this.skinArt(skin))).width(42).height(42).objectFit(ImageFit.Cover)
          .borderRadius(10).opacity(0.95).accessibilityLevel('no')
      }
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

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      SkinBackdrop({ skinId: this.paletteId, showArtwork: true, quietArtwork: true })
      Column({ space: 12 }) {
        this.header()
        Text('切换后立即生效并保存在本机。背景、导航、会话卡片与输入区会跟随皮肤变化。')
          .fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
        Scroll() {
          Column({ space: 14 }) {
            UiGroupHead({ title: '皮肤 · ' + SKINS.length + ' 套', viewId: 'appearance_skins' })
            UiGroup({ viewId: 'appearance_skins', translucent: true }) {
              ForEach(SKINS, (skin: Skin, index: number) => {
                this.skinRow(skin, index)
              }, (skin: Skin) => skin.id)
            }
            Text('皮肤素材与 Android 版同源，均由仓库 public/skins 的立绘裁切而来。')
              .fontSize(11).fontColor(palette(this.paletteId).textDisabled).width('100%')
          }.width('100%').padding({ bottom: 24 }).alignItems(HorizontalAlign.Start)
        }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
      }.width('100%').height('100%').padding(16).constraintSize({ maxWidth: 720 }).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').id('appearance_page')
  }
}
