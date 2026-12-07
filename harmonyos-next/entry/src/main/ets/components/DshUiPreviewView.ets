import { DshUiBlock, DshUiCell, DshUiSpan } from '../services/DshUiPreview';
import { PALETTE_KEY, palette } from '../services/Appearance';

/**
 * dsh-ui / HTML 围栏的只读原生预览。
 * 数据已由 DshUiPreview.ets 清洗为块模型；这里只做展示，不执行脚本、不加载资源、不提供链接。
 */
@Component
export struct DshUiPreviewView {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop blocks: DshUiBlock[] = [];
  @Prop sourceKind: string = '';

  private toneColor(tone?: string): ResourceColor {
    if (tone === 'positive') return palette(this.paletteId).success;
    if (tone === 'negative') return palette(this.paletteId).error;
    if (tone === 'warning') return palette(this.paletteId).warning;
    if (tone === 'accent') return palette(this.paletteId).accent;
    if (tone === 'muted') return palette(this.paletteId).muted;
    return palette(this.paletteId).ink;
  }

  private headingSize(level: number): number {
    if (level <= 1) return 20;
    if (level === 2) return 18;
    if (level === 3) return 17;
    return 16;
  }

  private partsText(parts: DshUiSpan[]): string {
    let text = '';
    for (const part of parts) text += part.text;
    return text;
  }

  @Builder
  private rich(parts: DshUiSpan[], size: number, weight: FontWeight) {
    Text() {
      ForEach(parts, (part: DshUiSpan) => {
        if (part.code) {
          Span(part.text).fontFamily('monospace').fontSize(size - 1)
            .fontColor(this.toneColor(part.tone))
            .fontWeight(part.bold ? FontWeight.Bold : weight)
        } else {
          Span(part.text)
            .fontWeight(part.bold ? FontWeight.Bold : weight)
            .fontStyle(part.italic ? FontStyle.Italic : FontStyle.Normal)
            .fontColor(this.toneColor(part.tone))
            .decoration({
              type: part.strike ? TextDecorationType.LineThrough :
                part.underline ? TextDecorationType.Underline : TextDecorationType.None,
            })
        }
      }, (part: DshUiSpan, index: number) => index + ':' + part.text + ':' + (part.tone ?? '') +
        String(part.bold) + String(part.italic) + String(part.code))
    }.fontSize(size).fontWeight(weight).fontColor(palette(this.paletteId).ink).width('100%')
      .wordBreak(WordBreak.BREAK_WORD).lineHeight(size + 6)
      .copyOption(CopyOptions.LocalDevice).textSelectable(TextSelectableMode.SELECTABLE_UNFOCUSABLE)
  }

  @Builder
  private listItem(item: DshUiBlock) {
    Row({ space: 8 }) {
      Text(item.marker ?? '•').fontSize(15).fontColor(palette(this.paletteId).muted)
      Column() {
        this.rich(item.parts, 15, FontWeight.Normal)
      }.layoutWeight(1)
    }.width('100%').alignItems(VerticalAlign.Top).padding({ left: (item.level ?? 0) * 12 })
  }

  @Builder
  private statBlock(item: DshUiBlock) {
    Column({ space: 3 }) {
      if (item.label) {
        Text(item.label).fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
      }
      if (item.valueText) {
        Text(item.valueText).fontSize(22).fontWeight(FontWeight.Bold)
          .fontColor(palette(this.paletteId).ink).width('100%')
      }
      if (item.subtitle) {
        Text(item.subtitle).fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
      }
      if (item.delta) {
        Text(item.delta).fontSize(13).fontColor(this.toneColor(item.tone)).width('100%')
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(10)
      .borderRadius(8).backgroundColor(palette(this.paletteId).bg2)
  }

  @Builder
  private progressBlock(item: DshUiBlock) {
    Column({ space: 4 }) {
      Row() {
        Text(item.label || '进度').fontSize(13).fontColor(palette(this.paletteId).muted).layoutWeight(1)
        Text(item.valueText || ((item.value ?? 0) + '%')).fontSize(13).fontColor(palette(this.paletteId).ink)
      }.width('100%')
      Progress({ value: item.value ?? 0, total: 100, type: ProgressType.Linear }).width('100%')
      if (item.target !== undefined) {
        Text('目标 ' + item.target + '%').fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private calloutBlock(item: DshUiBlock) {
    Column({ space: 3 }) {
      if (item.label) {
        Text(item.label).fontSize(13).fontWeight(FontWeight.Medium)
          .fontColor(palette(this.paletteId).warning).width('100%')
      }
      if (item.parts.length) this.rich(item.parts, 14, FontWeight.Normal)
    }.width('100%').alignItems(HorizontalAlign.Start).padding(10).borderRadius(8)
      .backgroundColor(palette(this.paletteId).bg2)
      .border({ width: { left: 3 }, color: palette(this.paletteId).warning })
  }

  @Builder
  private tableBlock(rows: DshUiCell[][]) {
    Scroll() {
      Column() {
        ForEach(rows, (row: DshUiCell[], rowIndex: number) => {
          Row() {
            ForEach(row, (cell: DshUiCell, column: number) => {
              Column() {
                if (cell.parts.length) {
                  this.rich(cell.parts, 13, cell.header ? FontWeight.Medium : FontWeight.Normal)
                }
              }.width(136).padding(8).border({ width: { right: 1 }, color: palette(this.paletteId).line })
            }, (cell: DshUiCell, column: number) => String(column))
          }.alignItems(VerticalAlign.Top)
            .backgroundColor(rowIndex === 0 ? palette(this.paletteId).panel2 : palette(this.paletteId).surface)
            .border({ width: { bottom: 1 }, color: palette(this.paletteId).line })
        }, (row: DshUiCell[], rowIndex: number) => String(rowIndex))
      }.alignItems(HorizontalAlign.Start)
    }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto).width('100%')
      .align(Alignment.TopStart).borderRadius(8).clip(true)
  }

  @Builder
  private codeBlock(text: string) {
    Scroll() {
      Text(text).fontSize(13).fontFamily('monospace').fontColor(palette(this.paletteId).ink)
        .lineHeight(20).padding(8).copyOption(CopyOptions.LocalDevice)
        .textSelectable(TextSelectableMode.SELECTABLE_UNFOCUSABLE)
    }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto).width('100%')
      .align(Alignment.TopStart).borderRadius(8).backgroundColor(palette(this.paletteId).codeBg).border({ width: 1, color: palette(this.paletteId).line })
  }

  @Builder
  private blockView(item: DshUiBlock) {
    if (item.kind === 'heading') {
      this.rich(item.parts, this.headingSize(item.level ?? 1), FontWeight.Bold)
    } else if (item.kind === 'list') {
      this.listItem(item)
    } else if (item.kind === 'table') {
      if (item.label) {
        Text(item.label).fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
      }
      this.tableBlock(item.rows ?? [])
    } else if (item.kind === 'quote') {
      Column() {
        this.rich(item.parts, 15, FontWeight.Normal)
      }.width('100%').padding({ left: 10 })
        .border({ width: { left: 3 }, color: palette(this.paletteId).accentText })
    } else if (item.kind === 'rule') {
      Divider().color(palette(this.paletteId).muted).width('100%')
    } else if (item.kind === 'code') {
      this.codeBlock(item.text ?? '')
    } else if (item.kind === 'note') {
      Text(item.text ?? this.partsText(item.parts)).fontSize(13).fontColor(palette(this.paletteId).muted)
        .width('100%').padding(8).borderRadius(6).backgroundColor(palette(this.paletteId).bg2)
    } else if (item.kind === 'badge') {
      Text(item.text ?? this.partsText(item.parts)).fontSize(13)
        .fontColor(palette(this.paletteId).accentText).padding({ left: 8, right: 8, top: 3, bottom: 3 })
        .borderRadius(6).backgroundColor(palette(this.paletteId).accentSoft)
    } else if (item.kind === 'stat') {
      this.statBlock(item)
    } else if (item.kind === 'progress') {
      this.progressBlock(item)
    } else if (item.kind === 'callout') {
      this.calloutBlock(item)
    } else {
      this.rich(item.parts, 15, FontWeight.Normal)
    }
  }

  build() {
    Column({ space: 8 }) {
      ForEach(this.blocks, (item: DshUiBlock, index: number) => {
        this.blockView(item)
      }, (item: DshUiBlock, index: number) =>
        index + ':' + item.kind + ':' + (item.level ?? item.marker ?? item.label ?? '') + ':' +
          this.partsText(item.parts) + ':' + (item.text ?? ''))
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
