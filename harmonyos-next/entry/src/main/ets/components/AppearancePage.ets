import { PALETTE_KEY, SKINS, Skin, palette, skinFinish } from '../services/Appearance';
import { SkinBackdrop } from './SkinBackdrop';

// 外观与皮肤：14 套皮肤的即时预览与切换入口。选择结果由 Index 写入 AppStorage 与 preferences。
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
    Row({ space: 12 }) {
      Button('返回').id('close_appearance').type(ButtonType.Normal).borderRadius(12).onClick(this.onExit)
      Column({ space: 3 }) {
        Text('外观与皮肤').fontSize(24).fontWeight(FontWeight.Bold).fontColor(palette(this.paletteId).ink)
        Text('当前：' + this.selectedLabel()).id('appearance_current').fontSize(13)
          .fontColor(palette(this.paletteId).muted)
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.width('100%')
  }

  @Builder
  private skinRow(skin: Skin) {
    Row({ space: 12 }) {
      if (this.skinArt(skin)) {
        Image($rawfile('skins/' + this.skinArt(skin))).width(46).height(46).objectFit(ImageFit.Cover)
          .borderRadius(10).opacity(0.95).accessibilityLevel('no')
      }
      Column({ space: 6 }) {
        Row({ space: 6 }) {
          Text(skin.label).fontSize(16).fontWeight(FontWeight.Medium)
            .fontColor(this.paletteId === skin.id ? palette(this.paletteId).accentText : palette(this.paletteId).ink)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(skin.dark ? '深色' : '浅色').fontSize(11).fontColor(palette(this.paletteId).muted)
            .padding({ left: 6, right: 6, top: 1, bottom: 1 }).borderRadius(6)
            .backgroundColor(palette(this.paletteId).bubble)
        }.width('100%')
        Row({ space: 4 }) {
          ForEach(this.swatches(skin), (color: string, index: number) => {
            Row().width(14).height(14).borderRadius(7).backgroundColor(color)
              .border({ width: 1, color: palette(this.paletteId).line })
          }, (color: string, index: number) => index + ':' + color)
          Text(skin.id).fontSize(11).fontColor(palette(this.paletteId).muted).margin({ left: 4 })
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.width('100%')
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      Text(this.paletteId === skin.id ? '✓' : '›').fontSize(this.paletteId === skin.id ? 18 : 22)
        .fontColor(this.paletteId === skin.id ? palette(this.paletteId).navAccent : palette(this.paletteId).muted)
    }.width('100%').padding(12).borderRadius(14)
      .backgroundColor(this.paletteId === skin.id ? palette(this.paletteId).bubble : palette(this.paletteId).card)
      .border({ width: 1, color: this.paletteId === skin.id ? palette(this.paletteId).accent : palette(this.paletteId).line })
      .id('appearance_skin_' + skin.id)
      .accessibilityText(skin.label)
      .accessibilitySelected(this.paletteId === skin.id)
      .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.98 })
      .animation({ duration: 200, curve: Curve.EaseOut })
      .onClick(() => this.onSelect(skin.id))
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      SkinBackdrop({ skinId: this.paletteId, showArtwork: true, quietArtwork: true })
      Column({ space: 12 }) {
        this.header()
        Text('切换后立即生效并保存在本机。背景、导航、会话卡片与输入区会跟随皮肤变化。')
          .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
        Scroll() {
          Column({ space: 10 }) {
            ForEach(SKINS, (skin: Skin) => {
              this.skinRow(skin)
            }, (skin: Skin) => skin.id)
          }.width('100%').padding({ bottom: 24 })
        }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
        Text('皮肤素材与 Android 版同源，均由仓库 public/skins 的立绘裁切而来。')
          .fontSize(11).fontColor(palette(this.paletteId).muted).width('100%')
      }.width('100%').height('100%').padding(18).constraintSize({ maxWidth: 720 }).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').id('appearance_page')
  }
}
