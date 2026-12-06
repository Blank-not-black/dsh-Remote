import { palette, skinFinish } from '../services/Appearance';

// 皮肤背景层：底色 + 渐变水洗 + 立绘/线稿。永远铺在内容之下，且不参与点击命中。
@Component
export struct SkinBackdrop {
  @Prop skinId: string = '';
  @Prop showArtwork: boolean = false;
  @Prop quietArtwork: boolean = false;

  build() {
    Stack({ alignContent: Alignment.BottomEnd }) {
      // 先铺不透明底色：空皮肤 id 时回退原生 canvas，避免首帧透出黑色或桌面。
      Row().width('100%').height('100%').backgroundColor(palette(this.skinId).canvas)
      if (skinFinish(this.skinId)) {
        Row().width('100%').height('100%').linearGradient({
          angle: 142,
          colors: [[skinFinish(this.skinId)?.wash ?? Color.Transparent, 0],
            [skinFinish(this.skinId)?.paper ?? Color.Transparent, 0.58],
            [skinFinish(this.skinId)?.paper ?? Color.Transparent, 1]]
        })
        if (this.showArtwork && skinFinish(this.skinId)?.lineArt) {
          Image($rawfile('skins/' + skinFinish(this.skinId)?.lineArt)).width('74%').height('57%')
            .position({ x: '26%', y: 0 }).objectFit(ImageFit.Contain)
            .opacity(this.quietArtwork ? 0.10 : 0.22)
        }
        if (this.showArtwork && skinFinish(this.skinId)?.wallpaper) {
          Image($rawfile('skins/' + skinFinish(this.skinId)?.wallpaper)).width('54%').height('55%')
            .objectFit(ImageFit.Contain).margin({ right: 8, bottom: 38 })
            .opacity(this.quietArtwork ? 0.12 : 0.43)
        }
      }
    }.width('100%').height('100%').clip(true).hitTestBehavior(HitTestMode.None).accessibilityLevel('no-hide-descendants')
  }
}
