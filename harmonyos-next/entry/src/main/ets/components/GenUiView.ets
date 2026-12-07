import { GENUI_EMPTY_NODE, GenUiDocument, GenUiNode, GenUiPair, emptyGenUiDocument, parseGenUi } from '../services/GenUi';
import { copyDeviceText } from '../services/Clipboard';
import { PALETTE_KEY, palette } from '../services/Appearance';

/**
 * DSH UI（GenUI）只读渲染器。
 *
 * 只消费 services/GenUi.ets 解析出来的纯数据，用系统 ArkUI 组件绘制安全子集：
 * 文本、卡片、行/列/网格、列表、键值对、指标、进度、徽标、提示块和代码。
 * - 不加载外部图片、链接、iframe 或任何网络资源；
 * - 不执行脚本，不读取模型给的路径；
 * - 不提供模型动作（没有 form/button 回传），只保留本地「复制原文」。
 * 解析失败或组件未支持时显示原文，行为与 Web 端只读子集一致。
 */

@Component
struct GenUiBlock {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  node: GenUiNode = GENUI_EMPTY_NODE;
  depth: number = 0;

  private textSize(): number {
    if (this.node.level === 1) return 20;
    if (this.node.level === 2) return 18;
    if (this.node.level === 3) return 16;
    return 15;
  }

  private gridRows(): GenUiNode[][] {
    const rows: GenUiNode[][] = [];
    const columns = Math.max(1, Math.min(4, this.node.columns));
    for (let index = 0; index < this.node.items.length; index += columns) {
      rows.push(this.node.items.slice(index, index + columns));
    }
    return rows;
  }

  private fillers(used: number): number[] {
    const columns = Math.max(1, Math.min(4, this.node.columns));
    const count = Math.max(0, columns - used);
    const values: number[] = [];
    for (let index = 0; index < count; index++) values.push(index);
    return values;
  }

  private progressLabel(): string {
    let label = String(this.node.percent) + '%';
    if (this.node.hasTarget) label += ' · 目标 ' + String(this.node.target) + '%';
    return label;
  }

  private childKey(prefix: string, child: GenUiNode, index: number): string {
    return prefix + index + ':' + child.kind + ':' + child.text + ':' + child.label + ':' +
      child.value + ':' + child.title + ':' + child.items.length;
  }

  @Builder
  private children() {
    ForEach(this.node.items, (child: GenUiNode, index: number) => {
      GenUiBlock({ node: child, depth: this.depth + 1 })
    }, (child: GenUiNode, index: number) => this.childKey('b', child, index))
  }

  @Builder
  private cells() {
    Column({ space: 8 }) {
      ForEach(this.gridRows(), (row: GenUiNode[], rowIndex: number) => {
        Row({ space: 8 }) {
          ForEach(row, (child: GenUiNode, index: number) => {
            Column() {
              GenUiBlock({ node: child, depth: this.depth + 1 })
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          }, (child: GenUiNode, index: number) => this.childKey('r' + rowIndex + 'c', child, index))
          ForEach(this.fillers(row.length), (filler: number, index: number) => {
            Column().layoutWeight(1).height(1)
          }, (filler: number, index: number) => 'f' + rowIndex + ':' + index)
        }.width('100%').alignItems(VerticalAlign.Top)
      }, (row: GenUiNode[], rowIndex: number) => 'row' + rowIndex + ':' + row.length)
    }.width('100%')
  }

  @Builder
  private listItems() {
    Column({ space: 6 }) {
      ForEach(this.node.items, (child: GenUiNode, index: number) => {
        Row({ space: 8 }) {
          Text('•').fontSize(14).fontColor(palette(this.paletteId).muted)
          Column({ space: 2 }) {
            if (child.label) {
              Text(child.label).fontSize(14).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink)
                .width('100%').wordBreak(WordBreak.BREAK_WORD)
            }
            if (child.text) {
              Text(child.text).fontSize(14).fontColor(palette(this.paletteId).ink).width('100%')
                .wordBreak(WordBreak.BREAK_WORD).copyOption(CopyOptions.LocalDevice)
            }
            if (child.subtitle) Text(child.subtitle).fontSize(12).fontColor(palette(this.paletteId).muted)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        }.width('100%').alignItems(VerticalAlign.Top)
      }, (child: GenUiNode, index: number) => this.childKey('l', child, index))
    }.width('100%')
  }

  @Builder
  private pairs() {
    Column({ space: 4 }) {
      ForEach(this.node.pairs, (pair: GenUiPair, index: number) => {
        Row({ space: 8 }) {
          Text(pair.key).fontSize(13).fontColor(palette(this.paletteId).muted).width('40%')
            .wordBreak(WordBreak.BREAK_WORD)
          Text(pair.value).fontSize(13).fontColor(palette(this.paletteId).ink).layoutWeight(1)
            .wordBreak(WordBreak.BREAK_WORD).copyOption(CopyOptions.LocalDevice)
        }.width('100%').alignItems(VerticalAlign.Top)
      }, (pair: GenUiPair, index: number) => 'p' + index + ':' + pair.key + ':' + pair.value)
    }.width('100%')
  }

  build() {
    if (this.node.kind === 'text') {
      Text(this.node.text).fontSize(this.textSize())
        .fontWeight(this.node.level > 0 ? FontWeight.Bold : FontWeight.Normal)
        .fontColor(palette(this.paletteId).ink).width('100%').wordBreak(WordBreak.BREAK_WORD)
        .copyOption(CopyOptions.LocalDevice)
    } else if (this.node.kind === 'card') {
      Column({ space: 8 }) {
        if (this.node.title) {
          Text(this.node.title).fontSize(15).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink)
            .width('100%').wordBreak(WordBreak.BREAK_WORD)
        }
        this.children()
      }.width('100%').padding(10).borderRadius(palette(this.paletteId).radius).backgroundColor(palette(this.paletteId).bg2)
        .border({ width: 1, color: palette(this.paletteId).line }).alignItems(HorizontalAlign.Start)
    } else if (this.node.kind === 'grid') {
      Column({ space: 8 }) {
        if (this.node.title) {
          Text(this.node.title).fontSize(15).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink)
            .width('100%')
        }
        this.cells()
      }.width('100%').alignItems(HorizontalAlign.Start)
    } else if (this.node.kind === 'row' || this.node.kind === 'col') {
      // 手机窄屏按列堆叠，避免行内容被挤成不可读的一行。
      Column({ space: 8 }) {
        if (this.node.title) {
          Text(this.node.title).fontSize(15).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink)
            .width('100%')
        }
        this.children()
      }.width('100%').alignItems(HorizontalAlign.Start)
    } else if (this.node.kind === 'list') {
      Column({ space: 6 }) {
        if (this.node.title) {
          Text(this.node.title).fontSize(15).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink)
            .width('100%')
        }
        this.listItems()
      }.width('100%').alignItems(HorizontalAlign.Start)
    } else if (this.node.kind === 'keyvalue') {
      Column({ space: 6 }) {
        if (this.node.title) {
          Text(this.node.title).fontSize(15).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink)
            .width('100%')
        }
        this.pairs()
      }.width('100%').alignItems(HorizontalAlign.Start)
    } else if (this.node.kind === 'stat') {
      Column({ space: 3 }) {
        if (this.node.title) {
          Text(this.node.title).fontSize(13).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink)
            .width('100%').wordBreak(WordBreak.BREAK_WORD)
        }
        if (this.node.label) {
          Text(this.node.label).fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
            .wordBreak(WordBreak.BREAK_WORD)
        }
        if (this.node.value) {
          Text(this.node.value).fontSize(24).fontWeight(FontWeight.Bold).fontColor(palette(this.paletteId).ink)
            .width('100%').wordBreak(WordBreak.BREAK_WORD)
        }
        if (this.node.delta) {
          Text(this.node.delta).fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
            .wordBreak(WordBreak.BREAK_WORD)
        }
        if (this.node.subtitle) {
          Text(this.node.subtitle).fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
            .wordBreak(WordBreak.BREAK_WORD)
        }
      }.width('100%').padding(10).borderRadius(8).backgroundColor(palette(this.paletteId).bg2)
        .alignItems(HorizontalAlign.Start)
    } else if (this.node.kind === 'progress') {
      Column({ space: 5 }) {
        if (this.node.label) {
          Text(this.node.label).fontSize(13).fontColor(palette(this.paletteId).ink).width('100%')
            .wordBreak(WordBreak.BREAK_WORD)
        }
        Progress({ value: this.node.percent, total: 100, type: ProgressType.Linear }).width('100%')
        Text(this.progressLabel()).fontSize(12).fontColor(palette(this.paletteId).muted)
      }.width('100%').alignItems(HorizontalAlign.Start)
    } else if (this.node.kind === 'badge') {
      Text(this.node.label).fontSize(12).fontColor(palette(this.paletteId).ink)
        .padding({ left: 9, right: 9, top: 2, bottom: 2 }).borderRadius(20)
        .border({ width: 1, color: palette(this.paletteId).line })
    } else if (this.node.kind === 'callout') {
      Column({ space: 4 }) {
        if (this.node.title) {
          Text(this.node.title).fontSize(14).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink)
            .width('100%').wordBreak(WordBreak.BREAK_WORD)
        }
        if (this.node.text) {
          Text(this.node.text).fontSize(14).fontColor(palette(this.paletteId).ink).width('100%')
            .wordBreak(WordBreak.BREAK_WORD).copyOption(CopyOptions.LocalDevice)
        }
      }.width('100%').padding({ left: 10, right: 10, top: 8, bottom: 8 })
        .border({ width: { left: 3 }, color: palette(this.paletteId).accentText }).alignItems(HorizontalAlign.Start)
    } else if (this.node.kind === 'code') {
      Scroll() {
        Text(this.node.text).fontSize(13).fontFamily('monospace').fontColor(palette(this.paletteId).ink)
          .lineHeight(20).padding(10).copyOption(CopyOptions.LocalDevice)
      }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto).width('100%')
        .align(Alignment.TopStart).borderRadius(8).backgroundColor(palette(this.paletteId).codeBg).border({ width: 1, color: palette(this.paletteId).line })
    } else if (this.node.kind === 'divider') {
      Divider().color(palette(this.paletteId).line).width('100%')
    } else if (this.node.kind === 'spacer') {
      Column().height(12).width('100%')
    } else if (this.node.kind === 'item') {
      Column({ space: 2 }) {
        if (this.node.label) {
          Text(this.node.label).fontSize(14).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink)
            .width('100%').wordBreak(WordBreak.BREAK_WORD)
        }
        if (this.node.text) {
          Text(this.node.text).fontSize(14).fontColor(palette(this.paletteId).ink).width('100%')
            .wordBreak(WordBreak.BREAK_WORD).copyOption(CopyOptions.LocalDevice)
        }
        if (this.node.subtitle) Text(this.node.subtitle).fontSize(12).fontColor(palette(this.paletteId).muted)
      }.width('100%').alignItems(HorizontalAlign.Start)
    } else {
      // 未支持组件与解析异常都保留原文，不做任何动作。
      Column({ space: 4 }) {
        Text(this.node.reason ? '暂不支持 / Unsupported: ' + this.node.reason : '暂不支持 / Unsupported')
          .fontSize(12).fontColor(palette(this.paletteId).error).width('100%').wordBreak(WordBreak.BREAK_WORD)
        if (this.node.text) {
          Text(this.node.text).fontSize(12).fontFamily('monospace').fontColor(palette(this.paletteId).muted)
            .width('100%').wordBreak(WordBreak.BREAK_ALL).copyOption(CopyOptions.LocalDevice)
        }
      }.width('100%').padding({ left: 8 }).border({ width: { left: 2 }, color: palette(this.paletteId).error })
        .alignItems(HorizontalAlign.Start)
    }
  }
}

@Component
export struct GenUiView {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop @Watch('reparse') source: string = '';
  @Prop viewId: string = '';
  @Prop copyEnabled: boolean = false;
  @State private document: GenUiDocument = emptyGenUiDocument();
  @State private showSource: boolean = false;
  @State private feedback: string = '';
  @State private copying: boolean = false;
  private visible: boolean = false;
  private appearance: number = 0;
  private timer: number = -1;

  aboutToAppear(): void {
    this.visible = true;
    this.reparse();
  }

  aboutToDisappear(): void {
    this.visible = false;
    this.appearance++;
    clearTimeout(this.timer);
  }

  private reparse(): void {
    this.document = parseGenUi(this.source);
    this.showSource = false;
  }

  private async copySource(): Promise<void> {
    if (!this.visible || this.copying || !this.copyEnabled || !this.source) return;
    const appearance = this.appearance;
    this.copying = true;
    clearTimeout(this.timer);
    try {
      await copyDeviceText(this.source);
      if (this.visible && this.appearance === appearance) this.feedback = '已复制';
    } catch {
      if (this.visible && this.appearance === appearance) this.feedback = '复制失败';
    } finally {
      if (this.visible && this.appearance === appearance) {
        this.copying = false;
        this.timer = setTimeout(() => this.feedback = '', 2500);
      }
    }
  }

  private fallbackLabel(): string {
    return this.document.reason
      ? '未识别为可预览的 DSH UI 结构（' + this.document.reason + '），已显示原文。'
      : '未识别为可预览的 DSH UI 结构，已显示原文。';
  }

  private nodeKey(node: GenUiNode, index: number): string {
    return index + ':' + node.kind + ':' + node.title + ':' + node.text + ':' + node.label + ':' +
      node.value + ':' + node.items.length + ':' + node.pairs.length;
  }

  build() {
    Column({ space: 8 }) {
      Row() {
        Text('DSH UI · 只读预览 / Read-only').fontSize(11).fontColor(palette(this.paletteId).muted).layoutWeight(1)
        if (this.document.ok) {
          Button(this.showSource ? '预览' : '源码').id(this.viewId + '_genui_view').type(ButtonType.Normal)
            .height(32).constraintSize({ minWidth: 44 }).borderRadius(8).fontSize(12)
            .backgroundColor(Color.Transparent).fontColor(palette(this.paletteId).accentText)
            .onClick(() => { this.showSource = !this.showSource; })
        }
        if (this.copyEnabled && this.source) {
          Button(this.feedback || '复制原文').id(this.viewId + '_genui_copy').type(ButtonType.Normal)
            .height(32).constraintSize({ minWidth: 44 }).borderRadius(8).fontSize(12)
            .backgroundColor(Color.Transparent).fontColor(palette(this.paletteId).ink)
            .enabled(!this.copying).onClick(() => { void this.copySource(); })
        }
      }.width('100%').constraintSize({ minHeight: 28 })
      if (this.showSource) {
        Scroll() {
          Text(this.source).fontSize(12).fontFamily('monospace').fontColor(palette(this.paletteId).ink)
            .lineHeight(18).padding(8).copyOption(CopyOptions.LocalDevice)
        }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto).width('100%')
          .align(Alignment.TopStart).borderRadius(8).backgroundColor(palette(this.paletteId).codeBg).border({ width: 1, color: palette(this.paletteId).line })
      } else if (this.document.ok) {
        if (this.document.title) {
          Text(this.document.title).fontSize(17).fontWeight(FontWeight.Bold).fontColor(palette(this.paletteId).ink)
            .width('100%').wordBreak(WordBreak.BREAK_WORD)
        }
        ForEach(this.document.nodes, (node: GenUiNode, index: number) => {
          GenUiBlock({ node: node, depth: 0 })
        }, (node: GenUiNode, index: number) => this.nodeKey(node, index))
      } else {
        Text(this.fallbackLabel()).fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
          .wordBreak(WordBreak.BREAK_WORD)
        Scroll() {
          Text(this.source).fontSize(12).fontFamily('monospace').fontColor(palette(this.paletteId).ink)
            .lineHeight(18).padding(8).copyOption(CopyOptions.LocalDevice)
        }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto).width('100%')
          .align(Alignment.TopStart).borderRadius(8).backgroundColor(palette(this.paletteId).codeBg).border({ width: 1, color: palette(this.paletteId).line })
      }
    }.id(this.viewId).width('100%').alignItems(HorizontalAlign.Start).padding(12)
      .borderRadius(12).border({ width: 1, color: palette(this.paletteId).line })
      .backgroundColor(palette(this.paletteId).surface)
  }
}
