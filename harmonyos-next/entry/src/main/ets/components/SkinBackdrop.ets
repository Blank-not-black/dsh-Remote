import { ARTWORK_OPACITY, ARTWORK_SIZE, palette, skinFinish } from '../services/Appearance';
import { customIcon, customPack } from '../services/CustomSkinLibrary';
import type { ArtworkSize } from '../services/Appearance';

// Match the web pack's static accent pattern. No animation loop or image downloads.
@Component
export struct SkinPattern {
  @Prop @Watch('paint') mode: string = 'none';
  @Prop @Watch('paint') accent: string = '';
  private context: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));

  private paint(): void {
    const width = this.context.width;
    const height = this.context.height;
    if (width <= 0 || height <= 0) return;
    this.context.clearRect(0, 0, width, height);
    if (!/^#[0-9a-fA-F]{6}$/.test(this.accent)) return;
    this.context.fillStyle = this.accent;
    if (this.mode === 'grid') {
      for (let x = 0; x < width; x += 32) this.context.fillRect(x, 0, 1, height);
      for (let y = 0; y < height; y += 32) this.context.fillRect(0, y, width, 1);
    } else if (this.mode === 'dots') {
      this.context.beginPath();
      for (let x = 11; x < width; x += 22) {
        for (let y = 11; y < height; y += 22) {
          this.context.moveTo(x + 1.25, y);
          this.context.arc(x, y, 1.25, 0, 2 * Math.PI);
        }
      }
      this.context.fill();
    }
  }

  build() {
    Canvas(this.context).width('100%').height('100%').opacity(this.mode === 'grid' ? 0.06 : 0.08)
      .onReady(() => this.paint()).hitTestBehavior(HitTestMode.None).accessibilityLevel('no')
  }
}

// 皮肤背景层：底色 + 渐变水洗 + 立绘/线稿。永远铺在内容之下，且不参与点击命中。
// artworkLevel 控制立绘强度（连接后所有页面都绘制立绘，只调不透明度；数值集中在 Appearance 的
// ARTWORK_OPACITY / ARTWORK_SIZE，便于真机微调）：
//   full  = 线稿 0.22 / 立绘 0.43，会话对话页；
//   panel = 线稿 0.50 / 立绘 0.55，其余页面（会话首页、文件、更多、设置整页与子路由），人物尽量可见；
//   quiet = 线稿 0.10 / 立绘 0.12，启动/未连接/配对首屏，只保留氛围。
@Component
export struct SkinBackdrop {
  @Prop skinId: string = '';
  @Prop showArtwork: boolean = true;
  @Prop artworkLevel: string = 'panel';

  private lineArtOpacity(): number {
    if (this.artworkLevel === 'full') return ARTWORK_OPACITY.full.lineArt;
    if (this.artworkLevel === 'quiet') return ARTWORK_OPACITY.quiet.lineArt;
    return ARTWORK_OPACITY.panel.lineArt;
  }

  private wallpaperOpacity(): number {
    if (this.artworkLevel === 'full') return ARTWORK_OPACITY.full.wallpaper;
    if (this.artworkLevel === 'quiet') return ARTWORK_OPACITY.quiet.wallpaper;
    return ARTWORK_OPACITY.panel.wallpaper;
  }

  private artworkSize(): ArtworkSize {
    if (this.artworkLevel === 'full') return ARTWORK_SIZE.full;
    if (this.artworkLevel === 'quiet') return ARTWORK_SIZE.quiet;
    return ARTWORK_SIZE.panel;
  }

  build() {
    Stack({ alignContent: Alignment.BottomEnd }) {
      // 先铺不透明底色：空皮肤 id 时回退原生 canvas，避免首帧透出黑色或桌面。
      Row().width('100%').height('100%').backgroundColor(palette(this.skinId).canvas)
      if (this.showArtwork && customIcon(this.skinId, 'wallpaper')) {
        if (customPack(this.skinId)?.wallpaper?.fit === 'tile') {
          Row().width('100%').height('100%')
            .backgroundImage(customIcon(this.skinId, 'wallpaper'), ImageRepeat.XY)
            .backgroundImageSize({ width: customPack(this.skinId)?.wallpaper?.tileSize ?? 128 })
            .opacity((customPack(this.skinId)?.wallpaper?.opacity ?? 32) / 100)
        } else {
          Row().width('100%').height('100%')
            .backgroundImage(customIcon(this.skinId, 'wallpaper'), ImageRepeat.NoRepeat)
            .backgroundImageSize(customPack(this.skinId)?.wallpaper?.fit === 'contain' ? ImageSize.Contain : ImageSize.Cover)
            .backgroundImagePosition({ x: String(customPack(this.skinId)?.wallpaper?.x ?? 50) + '%',
              y: String(customPack(this.skinId)?.wallpaper?.y ?? 50) + '%' })
            .opacity((customPack(this.skinId)?.wallpaper?.opacity ?? 32) / 100)
        }
      }
      if (this.showArtwork && ['grid', 'dots'].includes(customPack(this.skinId)?.pattern ?? '')) {
        SkinPattern({ mode: customPack(this.skinId)?.pattern ?? 'none', accent: customPack(this.skinId)?.colors.accent ?? '' })
      }
      if (this.showArtwork && customIcon(this.skinId, 'portrait')) {
        Image(customIcon(this.skinId, 'portrait')).width(this.artworkSize().wallpaperWidth)
          .height(this.artworkSize().wallpaperHeight).constraintSize({ maxWidth: 640, maxHeight: 720 })
          .objectFit(ImageFit.Contain).margin({ right: 8, bottom: 38 }).opacity(this.wallpaperOpacity())
      }
      if (skinFinish(this.skinId)) {
        Row().width('100%').height('100%').linearGradient({
          angle: 142,
          colors: [[skinFinish(this.skinId)?.wash ?? Color.Transparent, 0],
            [skinFinish(this.skinId)?.paper ?? Color.Transparent, 0.58],
            [skinFinish(this.skinId)?.paper ?? Color.Transparent, 1]]
        })
        if (this.showArtwork && skinFinish(this.skinId)?.lineArt) {
          Image($rawfile('skins/' + skinFinish(this.skinId)?.lineArt))
            .width(this.artworkSize().lineArtWidth).height(this.artworkSize().lineArtHeight)
            .constraintSize({ maxWidth: 560, maxHeight: 520 })
            .position({ x: '26%', y: 0 }).objectFit(ImageFit.Contain)
            .opacity(this.lineArtOpacity())
        }
        if (this.showArtwork && skinFinish(this.skinId)?.wallpaper) {
          Image($rawfile('skins/' + skinFinish(this.skinId)?.wallpaper))
            .width(this.artworkSize().wallpaperWidth).height(this.artworkSize().wallpaperHeight)
            .constraintSize({ maxWidth: 640, maxHeight: 720 })
            .objectFit(ImageFit.Contain).margin({ right: 8, bottom: 38 })
            .opacity(this.wallpaperOpacity())
        }
      }
    }.width('100%').height('100%').clip(true).hitTestBehavior(HitTestMode.None).accessibilityLevel('no-hide-descendants')
      // 背景层可以铺到状态栏/手势条下面（视觉无缝），正文仍由页面默认安全区避让。
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }
}
