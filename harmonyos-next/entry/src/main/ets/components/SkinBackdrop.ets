import { palette, skinFinish } from '../services/Appearance';

// 皮肤背景层：底色 + 渐变水洗 + 立绘/线稿。永远铺在内容之下，且不参与点击命中。
// artworkLevel 控制立绘强度（连接后所有页面都绘制立绘，只调不透明度）：
//   full  = 线稿 0.22 / 立绘 0.43，会话对话页；
//   panel = 线稿 0.16 / 立绘 0.28，其余页面（会话首页、文件、更多、设置整页与子路由），人物能透出来但不抢文字；
//   quiet = 线稿 0.10 / 立绘 0.12，启动/未连接/配对首屏，只保留氛围。
@Component
export struct SkinBackdrop {
  @Prop skinId: string = '';
  @Prop showArtwork: boolean = true;
  @Prop artworkLevel: string = 'panel';

  private lineArtOpacity(): number {
    if (this.artworkLevel === 'full') return 0.22;
    if (this.artworkLevel === 'quiet') return 0.10;
    return 0.16;
  }

  private wallpaperOpacity(): number {
    if (this.artworkLevel === 'full') return 0.43;
    if (this.artworkLevel === 'quiet') return 0.12;
    return 0.28;
  }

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
            .opacity(this.lineArtOpacity())
        }
        if (this.showArtwork && skinFinish(this.skinId)?.wallpaper) {
          Image($rawfile('skins/' + skinFinish(this.skinId)?.wallpaper)).width('54%').height('55%')
            .objectFit(ImageFit.Contain).margin({ right: 8, bottom: 38 })
            .opacity(this.wallpaperOpacity())
        }
      }
    }.width('100%').height('100%').clip(true).hitTestBehavior(HitTestMode.None).accessibilityLevel('no-hide-descendants')
  }
}
