import { common } from '@kit.AbilityKit';
import { InlinePart, MarkdownBlock, MarkdownCell, isWebLink, parseMarkdown } from '../services/Markdown';
import { buildDshUiPreview, DshUiPreview } from '../services/DshUiPreview';
import { copyDeviceText } from '../services/Clipboard';
import { isGenUiFence } from '../services/GenUi';
import { GenUiView } from './GenUiView';
import { DshUiPreviewView } from './DshUiPreviewView';
import { PALETTE_KEY, palette } from '../services/Appearance';

@Component
struct MarkdownCode {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop @Watch('refreshPreview') source: string = '';
  @Prop @Watch('refreshPreview') language: string = '';
  @Prop @Watch('refreshPreview') info: string = '';
  @Prop @Watch('refreshPreview') closed: boolean = false;
  /** 旧 dsh-ui/HTML 只读预览开关；false 时（如第三方 README）直接按源码块显示。 */
  @Prop @Watch('refreshPreview') previewEnabled: boolean = true;
  @Prop copyEnabled: boolean = false;
  @Prop copyId: string = '';
  @State private feedback: string = '';
  @State private copying: boolean = false;
  @State private preview: DshUiPreview | undefined = undefined;
  @State private showSource: boolean = false;
  private feedbackTimer: number = -1;
  private visible: boolean = false;
  private appearance: number = 0;

  aboutToAppear(): void {
    this.visible = true;
    this.copying = false;
    this.feedback = '';
    this.refreshPreview();
  }

  aboutToDisappear(): void {
    this.visible = false;
    this.appearance++;
    clearTimeout(this.feedbackTimer);
  }

  private refreshPreview(): void {
    this.showSource = false;
    this.preview = this.closed && this.previewEnabled
      ? buildDshUiPreview(this.previewLanguage(), this.source)
      : undefined;
  }

  private previewLanguage(): string {
    const info = this.info.toLowerCase().trim();
    if (/^(?:dsh-ui|json dsh-ui|dsh-ui json)$/.test(info)) return 'dsh-ui';
    return this.language.toLowerCase();
  }

  private languageName(): string {
    const language = this.previewLanguage();
    if (language === 'dsh-ui') return 'DSH UI（源码）';
    if (language === 'html' || language === 'htm') return 'HTML（源码）';
    return language === 'md' || language === 'markdown' ? 'Markdown' : language || '代码';
  }

  private headerName(): string {
    if (this.preview !== undefined && !this.showSource) {
      return this.previewLanguage() === 'dsh-ui' ? 'DSH UI · 只读预览' : 'HTML · 只读预览';
    }
    return this.languageName();
  }

  private async copy(): Promise<void> {
    if (!this.visible || this.copying || !this.copyEnabled || !this.source) return;
    const appearance = this.appearance;
    this.copying = true;
    clearTimeout(this.feedbackTimer);
    try {
      await copyDeviceText(this.source);
      if (this.visible && this.appearance === appearance) this.feedback = '已复制';
    } catch {
      if (this.visible && this.appearance === appearance) this.feedback = '复制失败';
    } finally {
      if (this.visible && this.appearance === appearance) {
        this.copying = false;
        this.feedbackTimer = setTimeout(() => this.feedback = '', 2500);
      }
    }
  }

  build() {
    Column() {
      Row() {
        Text(this.headerName()).fontSize(12).fontWeight(FontWeight.Medium)
          .fontColor(palette(this.paletteId).muted).layoutWeight(1)
        if (this.preview !== undefined) {
          Button(this.showSource ? '预览' : '源码').id(this.copyId + '_view').type(ButtonType.Normal)
            .height(44).constraintSize({ minWidth: 44 }).borderRadius(8).fontSize(12)
            .backgroundColor(Color.Transparent).fontColor(palette(this.paletteId).accentText)
            .onClick(() => {
              this.showSource = !this.showSource;
            })
        }
        if (this.copyEnabled && this.source) {
          Button(this.feedback || '复制').id(this.copyId).type(ButtonType.Normal)
            .height(44).constraintSize({ minWidth: 44 }).borderRadius(8).fontSize(12)
            .backgroundColor(Color.Transparent).fontColor(palette(this.paletteId).ink)
            .enabled(!this.copying).onClick(() => { void this.copy(); })
        }
      }.width('100%').padding({ left: 10, right: 4 }).constraintSize({ minHeight: 32 })
      Divider().color(palette(this.paletteId).line)
      if (this.preview !== undefined && !this.showSource) {
        Column() {
          DshUiPreviewView({ blocks: this.preview.blocks, sourceKind: this.preview.source })
        }.width('100%').padding(10)
      } else {
        Scroll() {
          Text(this.source).fontSize(13).fontFamily('monospace').fontColor(palette(this.paletteId).ink)
            .lineHeight(19).padding(10).fontSize(11.5).copyOption(CopyOptions.LocalDevice)
            .textSelectable(TextSelectableMode.SELECTABLE_UNFOCUSABLE)
        }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto).width('100%').align(Alignment.TopStart)
      }
    }.width('100%').borderRadius(8).clip(true).backgroundColor(palette(this.paletteId).codeBg).border({ width: 1, color: palette(this.paletteId).line })
  }
}

@Component
export struct MarkdownView {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop @Watch('updateBlocks') source: string = '';
  @Prop streaming: boolean = false;
  /**
   * DSH UI（GenUI）只读渲染开关，默认开启：已闭合的 `dsh-ui` 围栏（`dsh-ui` / `json dsh-ui` /
   * `dsh-ui json`）走 services/GenUi.ets 的安全子集（不执行脚本、不加载外链、无动作回传），
   * 解析失败或组件未支持时回退原文。与 Web `richContent` 一致，已闭合围栏即使消息仍在流式输出
   * 也渲染预览；未闭合围栏保持源码，避免半截 JSON。紧凑场景可显式传 false，
   * 范围与差异见 docs/genui-harmonyos.md。
   */
  @Prop genUiPreview: boolean = true;
  /**
   * 富内容总开关，默认开启；对应 Web `mdToHtml` 的 `richContent`。传 false 时同时关闭
   * `GenUiView` 与 `MarkdownCode` 的旧 dsh-ui/HTML 只读预览（例如第三方插件 README），
   * 所有围栏都按源码显示。
   */
  @Prop richContent: boolean = true;
  @Prop viewId: string = '';
  @State private blocks: MarkdownBlock[] = [];

  aboutToAppear(): void {
    this.updateBlocks();
  }

  private updateBlocks(): void {
    this.blocks = parseMarkdown(this.source);
  }

  /** 只有富内容开启、已闭合、且完整 info 属于三种 dsh-ui 写法的围栏才交给 GenUI；其余保持既有路径。 */
  private showsGenUi(item: MarkdownBlock): boolean {
    return this.richContent && this.genUiPreview && item.closed === true &&
      isGenUiFence(item.language ?? '', item.info ?? '');
  }

  private async openLink(address: string): Promise<void> {
    if (!isWebLink(address)) return;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    if (!context) return;
    try {
      await context.startAbility({ action: 'ohos.want.action.viewData', entities: ['entity.system.browsable'], uri: address });
    } catch {
      this.getUIContext().getPromptAction().showToast({ message: '无法打开此链接' });
    }
  }

  private cellAlign(cell: MarkdownCell): TextAlign {
    if (cell.align === 'center') return TextAlign.Center;
    return cell.align === 'right' ? TextAlign.End : TextAlign.Start;
  }

  @Builder
  private rich(parts: InlinePart[], size: number, weight: FontWeight, alignment: TextAlign = TextAlign.Start) {
    Text() {
      ForEach(parts, (part: InlinePart) => {
        if (part.href) {
          Span(part.text).fontColor(palette(this.paletteId).ink)
            .fontWeight(part.bold ? FontWeight.Bold : weight)
            .fontStyle(part.italic ? FontStyle.Italic : FontStyle.Normal)
            .decoration({ type: TextDecorationType.Underline })
            .onClick(() => { if (part.href) void this.openLink(part.href); })
        } else if (part.math) {
          Span(part.text).fontFamily('serif').fontWeight(part.bold ? FontWeight.Bold : weight)
        } else if (part.code) {
          Span(part.text).fontFamily('monospace').textBackgroundStyle({ color: palette(this.paletteId).accentSoft, radius: 4 })
        } else {
          Span(part.text).fontWeight(part.bold ? FontWeight.Bold : weight)
            .fontStyle(part.italic ? FontStyle.Italic : FontStyle.Normal)
            .decoration({ type: part.strike ? TextDecorationType.LineThrough : TextDecorationType.None })
        }
      }, (part: InlinePart, index: number) => index + ':' + part.text + ':' + (part.href ?? '') + ':' +
        String(part.bold) + String(part.italic) + String(part.strike) + String(part.code) + String(part.math))
    }.fontSize(size).fontWeight(weight).fontColor(palette(this.paletteId).ink).textAlign(alignment).width('100%')
      .wordBreak(WordBreak.BREAK_WORD).lineHeight(size + 7).copyOption(CopyOptions.LocalDevice)
      .textSelectable(TextSelectableMode.SELECTABLE_UNFOCUSABLE)
  }

  @Builder
  private table(rows: MarkdownCell[][]) {
    Scroll() {
      Column() {
        ForEach(rows, (row: MarkdownCell[], rowIndex: number) => {
          Row() {
            ForEach(row, (cell: MarkdownCell, column: number) => {
              Column() {
                this.rich(cell.parts, 13, rowIndex === 0 ? FontWeight.Medium : FontWeight.Normal, this.cellAlign(cell))
              }.width(136).padding(8).border({ width: { right: 1 }, color: palette(this.paletteId).line })
            }, (cell: MarkdownCell, column: number) => String(column))
          }.alignItems(VerticalAlign.Top).backgroundColor(rowIndex === 0 ? palette(this.paletteId).panel2 : palette(this.paletteId).surface)
            .border({ width: { bottom: 1 }, color: palette(this.paletteId).line })
        }, (row: MarkdownCell[], rowIndex: number) => String(rowIndex))
      }.alignItems(HorizontalAlign.Start)
    }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto).width('100%').align(Alignment.TopStart)
      .borderRadius(8).clip(true)
  }

  build() {
    Column({ space: 8 }) {
      if (this.blocks[0]?.kind === 'plain') {
        Text(this.source).fontSize(16).fontColor(palette(this.paletteId).ink).width('100%')
          .wordBreak(WordBreak.BREAK_WORD).copyOption(CopyOptions.LocalDevice)
          .textSelectable(TextSelectableMode.SELECTABLE_UNFOCUSABLE)
      } else {
        ForEach(this.blocks, (item: MarkdownBlock, index: number) => {
          if (item.kind === 'code') {
            if (this.showsGenUi(item)) {
              GenUiView({ source: item.text, viewId: this.viewId + '_genui_' + index,
                copyEnabled: !this.streaming })
            } else {
              MarkdownCode({ source: item.text, language: item.language ?? '', info: item.info ?? '',
                closed: item.closed === true, previewEnabled: this.richContent, copyEnabled: !this.streaming,
                copyId: this.viewId + '_copy_' + index })
            }
          } else if (item.kind === 'math') {
            Scroll() {
              Text(item.parts[0].text).fontSize(18).fontFamily('serif').fontColor(palette(this.paletteId).ink)
                .copyOption(CopyOptions.LocalDevice).textSelectable(TextSelectableMode.SELECTABLE_UNFOCUSABLE)
                .padding({ left: 8, right: 8, top: 6, bottom: 6 })
            }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto).width('100%')
          } else if (item.kind === 'table') {
            this.table(item.rows ?? [])
          } else if (item.kind === 'rule') {
            Divider().color(palette(this.paletteId).line).width('100%')
          } else if (item.kind === 'quote') {
            Column() {
              this.rich(item.parts, 15, FontWeight.Normal)
            }.width('100%').padding({ left: 10, top: 2, bottom: 2 }).border({ width: { left: 3 }, color: palette(this.paletteId).accentText })
          } else if (item.kind === 'list') {
            Row({ space: 8 }) {
              Text(item.marker ?? '•').fontSize(15).fontColor(palette(this.paletteId).muted)
              Column() {
                this.rich(item.parts, 15, FontWeight.Normal)
              }.layoutWeight(1)
            }.width('100%').alignItems(VerticalAlign.Top).padding({ left: (item.level ?? 0) * 12 })
          } else if (item.kind === 'heading') {
            this.rich(item.parts, Math.max(16, 24 - 2 * (item.level ?? 1)), FontWeight.Bold)
          } else {
            this.rich(item.parts, 16, FontWeight.Normal)
          }
        }, (item: MarkdownBlock, index: number) =>
          index + ':' + item.kind + ':' + (item.language ?? item.marker ?? item.level ?? '') + ':' + item.text)
      }
    }.width('100%').alignItems(HorizontalAlign.Start).id(this.viewId)
  }
}
