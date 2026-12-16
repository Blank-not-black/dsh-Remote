import { image } from '@kit.ImageKit';
import { util } from '@kit.ArkTS';
import {
  GENUI_EMPTY_NODE, GENUI_MAX_IMAGE_PIXELS, GENUI_MAX_IMAGE_SIDE, GenUiCell, GenUiChartPoint,
  GenUiDocument, GenUiImage, GenUiNode, GenUiPair, GenUiTableRow, emptyGenUiDocument, parseGenUi
} from '../services/GenUi';
import { copyDeviceText } from '../services/Clipboard';
import { PALETTE_KEY, palette } from '../services/Appearance';

/**
 * DSH UI（GenUI）只读渲染器。
 *
 * 只消费 services/GenUi.ets 解析出来的纯数据，用系统 ArkUI 组件绘制安全子集：
 * 文本、卡片、行/列/网格、列表、键值对、指标、进度、徽标、提示块、代码、
 * 表格、本地标签页、基础图表与严格校验的内嵌位图。
 * - 不加载外部图片、链接、iframe 或任何网络资源；
 * - 不执行脚本，不读取模型给的路径；
 * - 图片只解码 data URI 校验后的 base64 字节，且限制解码尺寸/像素；
 * - 不提供模型动作（没有 form/button 回传），只保留本地「复制原文」。
 * 解析失败或组件未支持时显示原文，行为与 Web 端只读子集一致。
 */

const CHART_WIDTH = 272;
const CHART_HEIGHT = 168;
const CHART_TOP = 8;
const CHART_LEFT = 4;
const CHART_PLOT_WIDTH = 264;
const CHART_PLOT_HEIGHT = 142;
const H_LABEL_WIDTH = 60;
const H_PLOT_WIDTH = 160;
const H_VALUE_WIDTH = 40;
const TABLE_CELL_WIDTH = 104;

interface GenUiBar {
  x: number;
  y: number;
  width: number;
  height: number;
  color: ResourceColor;
}

interface GenUiHBar {
  label: string;
  value: string;
  x: number;
  width: number;
  color: ResourceColor;
}

interface GenUiLineSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: ResourceColor;
}

interface GenUiDot {
  x: number;
  y: number;
  color: ResourceColor;
}

interface GenUiChartLabel {
  label: string;
}

interface GenUiDonutArc {
  command: string;
  color: ResourceColor;
}

interface GenUiLegend {
  label: string;
  value: string;
  color: ResourceColor;
}

@Component
struct GenUiBlock {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  node: GenUiNode = GENUI_EMPTY_NODE;
  depth: number = 0;
  @State private activeTab: number = 0;
  @State private imagePixel?: image.PixelMap = undefined;
  @State private imageFailed: boolean = false;
  private imageVisible: boolean = false;
  private imageGeneration: number = 0;

  aboutToAppear(): void {
    if (this.node.kind === 'image') {
      this.imageVisible = true;
      this.imageGeneration += 1;
      void this.decodeImage(this.imageGeneration);
    }
  }

  aboutToDisappear(): void {
    this.imageVisible = false;
    this.imageGeneration += 1;
    this.releaseImage();
  }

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
      child.value + ':' + child.title + ':' + child.items.length + ':' + child.rows.length + ':' +
      child.series.length + ':' + child.image.fingerprint + ':' + child.headers.length;
  }

  private activeTabIndex(): number {
    if (!this.node.items.length) return 0;
    return Math.max(0, Math.min(this.activeTab, this.node.items.length - 1));
  }

  private tabLabel(index: number): string {
    if (index < 0 || index >= this.node.items.length) return '';
    return this.node.items[index].label || ('标签 ' + String(index + 1));
  }

  private seriesColor(hex: string, index: number): ResourceColor {
    if (hex) return hex;
    const colors: ResourceColor[] = [
      palette(this.paletteId).accent, palette(this.paletteId).success,
      palette(this.paletteId).warning, palette(this.paletteId).error,
      palette(this.paletteId).info, palette(this.paletteId).accentText
    ];
    return colors[Math.abs(index) % colors.length];
  }

  private chartPoints(): GenUiChartPoint[] {
    return this.node.series.length ? this.node.series[0].points : [];
  }

  private chartRange(): number[] {
    let min = 0;
    let max = 0;
    if (this.node.stacked && this.node.chartKind === 'bars') {
      const count = this.node.series.length ? this.node.series[0].points.length : 0;
      for (let index = 0; index < count; index++) {
        let positive = 0;
        let negative = 0;
        for (const series of this.node.series) {
          if (index >= series.points.length) continue;
          const value = series.points[index].value;
          if (value >= 0) positive += value;
          else negative += value;
        }
        if (negative < min) min = negative;
        if (positive > max) max = positive;
      }
    } else {
      for (const series of this.node.series) {
        for (const point of series.points) {
          if (point.value < min) min = point.value;
          if (point.value > max) max = point.value;
        }
      }
    }
    if (!(max > min)) max = min + 1;
    return [min, max];
  }

  private chartY(value: number, min: number, max: number): number {
    return CHART_TOP + (max - value) / (max - min) * CHART_PLOT_HEIGHT;
  }

  private chartX(index: number, count: number): number {
    if (count <= 1) return CHART_LEFT + CHART_PLOT_WIDTH / 2;
    return CHART_LEFT + index / (count - 1) * CHART_PLOT_WIDTH;
  }

  private gridYs(): number[] {
    const range = this.chartRange();
    const min = range[0];
    const max = range[1];
    const values: number[] = [];
    for (let index = 0; index <= 4; index++) {
      const value = min + (max - min) * index / 4;
      values.push(this.chartY(value, min, max));
    }
    return values;
  }

  private verticalBars(): GenUiBar[] {
    const bars: GenUiBar[] = [];
    const points = this.chartPoints();
    if (!points.length) return bars;
    const range = this.chartRange();
    const min = range[0];
    const max = range[1];
    const count = points.length;
    const step = CHART_PLOT_WIDTH / count;
    const groupWidth = Math.min(step * 0.7, 28);
    const seriesCount = this.node.series.length;
    const stacked = this.node.stacked;
    const stackedWidth = Math.max(2, groupWidth);
    for (let index = 0; index < count; index++) {
      const center = CHART_LEFT + step * (index + 0.5);
      if (stacked) {
        let positive = 0;
        let negative = 0;
        for (let seriesIndex = 0; seriesIndex < seriesCount; seriesIndex++) {
          const series = this.node.series[seriesIndex];
          if (index >= series.points.length) continue;
          const point = series.points[index];
          const value = point.value;
          const base = value >= 0 ? positive : negative;
          const end = base + value;
          if (value >= 0) positive = end;
          else negative = end;
          const y1 = this.chartY(base, min, max);
          const y2 = this.chartY(end, min, max);
          const color = seriesCount === 1
            ? this.seriesColor(point.color, index)
            : this.seriesColor(series.color, seriesIndex);
          bars.push({
            x: center - stackedWidth / 2, y: Math.min(y1, y2), width: stackedWidth,
            height: Math.max(1, Math.abs(y2 - y1)), color: color
          });
        }
      } else {
        for (let seriesIndex = 0; seriesIndex < seriesCount; seriesIndex++) {
          const series = this.node.series[seriesIndex];
          if (index >= series.points.length) continue;
          const point = series.points[index];
          const y1 = this.chartY(0, min, max);
          const y2 = this.chartY(point.value, min, max);
          const lane = groupWidth / Math.max(1, seriesCount);
          const color = seriesCount === 1
            ? this.seriesColor(point.color, index)
            : this.seriesColor(series.color, seriesIndex);
          bars.push({
            x: center - groupWidth / 2 + seriesIndex * lane, y: Math.min(y1, y2),
            width: Math.max(1, lane - 1), height: Math.max(1, Math.abs(y2 - y1)), color: color
          });
        }
      }
    }
    return bars;
  }

  private horizontalBars(): GenUiHBar[] {
    const rows: GenUiHBar[] = [];
    const range = this.chartRange();
    const min = range[0];
    const max = range[1];
    const span = max - min;
    const zero = (0 - min) / span * H_PLOT_WIDTH;
    const seriesCount = this.node.series.length;
    for (let seriesIndex = 0; seriesIndex < seriesCount; seriesIndex++) {
      const series = this.node.series[seriesIndex];
      for (let index = 0; index < series.points.length; index++) {
        const point = series.points[index];
        const valueX = (point.value - min) / span * H_PLOT_WIDTH;
        const color = seriesCount === 1
          ? this.seriesColor(point.color, index)
          : this.seriesColor(series.color, seriesIndex);
        const label = seriesCount > 1
          ? (point.label || ('#' + String(index + 1))) + ' · ' + (series.label || ('系列 ' + String(seriesIndex + 1)))
          : (point.label || ('#' + String(index + 1)));
        rows.push({
          label: label, value: String(point.value), x: Math.min(zero, valueX),
          width: Math.max(1, Math.abs(valueX - zero)), color: color
        });
      }
    }
    return rows;
  }

  private lineSegments(): GenUiLineSegment[] {
    const segments: GenUiLineSegment[] = [];
    const count = this.chartPoints().length;
    if (count < 2) return segments;
    const range = this.chartRange();
    const min = range[0];
    const max = range[1];
    for (let seriesIndex = 0; seriesIndex < this.node.series.length; seriesIndex++) {
      const series = this.node.series[seriesIndex];
      const color = this.seriesColor(series.color, seriesIndex);
      for (let index = 0; index + 1 < series.points.length; index++) {
        segments.push({
          x1: this.chartX(index, count), y1: this.chartY(series.points[index].value, min, max),
          x2: this.chartX(index + 1, count), y2: this.chartY(series.points[index + 1].value, min, max),
          color: color
        });
      }
    }
    return segments;
  }

  private lineDots(): GenUiDot[] {
    const dots: GenUiDot[] = [];
    const count = this.chartPoints().length;
    if (!count || count > 24) return dots;
    const range = this.chartRange();
    for (let seriesIndex = 0; seriesIndex < this.node.series.length; seriesIndex++) {
      const series = this.node.series[seriesIndex];
      const color = this.seriesColor(series.color, seriesIndex);
      for (let index = 0; index < series.points.length; index++) {
        dots.push({
          x: this.chartX(index, count), y: this.chartY(series.points[index].value, range[0], range[1]),
          color: color
        });
      }
    }
    return dots;
  }

  private chartLabels(): GenUiChartLabel[] {
    const points = this.chartPoints();
    const labels: GenUiChartLabel[] = [];
    if (!points.length) return labels;
    const step = Math.max(1, Math.ceil(points.length / 8));
    for (let index = 0; index < points.length; index += step) {
      labels.push({ label: points[index].label || ('#' + String(index + 1)) });
    }
    return labels;
  }

  private donutTotal(): number {
    let total = 0;
    if (!this.node.series.length) return total;
    for (const point of this.node.series[0].points) total += point.value;
    return total;
  }

  private donutArc(centerX: number, centerY: number, radius: number,
    startAngle: number, endAngle: number): string {
    const x1 = centerX + radius * Math.cos(startAngle);
    const y1 = centerY + radius * Math.sin(startAngle);
    const x2 = centerX + radius * Math.cos(endAngle);
    const y2 = centerY + radius * Math.sin(endAngle);
    const large = endAngle - startAngle > Math.PI ? 1 : 0;
    return 'M ' + x1.toFixed(2) + ' ' + y1.toFixed(2) + ' A ' + String(radius) + ' ' + String(radius) +
      ' 0 ' + String(large) + ' 1 ' + x2.toFixed(2) + ' ' + y2.toFixed(2);
  }

  private donutArcs(): GenUiDonutArc[] {
    const arcs: GenUiDonutArc[] = [];
    if (!this.node.series.length) return arcs;
    const series = this.node.series[0];
    const total = this.donutTotal();
    if (!(total > 0)) return arcs;
    let start = -Math.PI / 2;
    for (let index = 0; index < series.points.length; index++) {
      const point = series.points[index];
      const fraction = point.value / total;
      if (fraction <= 0) continue;
      const end = start + fraction * Math.PI * 2;
      // 与 Web donut 一致：每段优先用数据点颜色，其次用主题调色板（不用系列色）。
      const color = this.seriesColor(point.color, index);
      if (fraction >= 0.9999) {
        arcs.push({ command: 'M 20 80 A 60 60 0 1 1 140 80 A 60 60 0 1 1 20 80', color: color });
      } else {
        arcs.push({ command: this.donutArc(80, 80, 60, start, end), color: color });
      }
      start = end;
    }
    return arcs;
  }

  private legendItems(): GenUiLegend[] {
    const items: GenUiLegend[] = [];
    if (this.node.chartKind === 'donut' && this.node.series.length) {
      const series = this.node.series[0];
      const total = this.donutTotal();
      for (let index = 0; index < series.points.length; index++) {
        const point = series.points[index];
        const percent = total > 0 ? (point.value / total * 100).toFixed(1) : '0.0';
        items.push({
          label: point.label || ('#' + String(index + 1)),
          value: String(point.value) + ' · ' + percent + '%',
          color: this.seriesColor(point.color, index)
        });
      }
    } else if (this.node.series.length > 1) {
      for (let index = 0; index < this.node.series.length; index++) {
        const series = this.node.series[index];
        items.push({
          label: series.label || ('系列 ' + String(index + 1)), value: '',
          color: this.seriesColor(series.color, index)
        });
      }
    }
    return items;
  }

  private sparkHeights(cell: GenUiCell): number[] {
    const heights: number[] = [];
    if (cell.spark.length < 2) return heights;
    let min = cell.spark[0];
    let max = cell.spark[0];
    for (let index = 1; index < cell.spark.length; index++) {
      if (cell.spark[index] < min) min = cell.spark[index];
      if (cell.spark[index] > max) max = cell.spark[index];
    }
    const span = max > min ? max - min : 1;
    // 单元格宽度有限：抽样到最多 20 根迷你柱，避免 spark 数据撑破横向布局。
    const step = Math.max(1, Math.ceil(cell.spark.length / 20));
    for (let index = 0; index < cell.spark.length; index += step) {
      heights.push(3 + (cell.spark[index] - min) / span * 15);
    }
    return heights;
  }

  private tableWidth(): number {
    return this.node.headers.length * TABLE_CELL_WIDTH;
  }

  private deltaColor(cell: GenUiCell): ResourceColor {
    if (!cell.hasValue) return palette(this.paletteId).muted;
    if (cell.value > 0) return palette(this.paletteId).success;
    if (cell.value < 0) return palette(this.paletteId).error;
    return palette(this.paletteId).muted;
  }

  private safeImageSize(width: number, height: number): boolean {
    return width > 0 && height > 0 && width <= GENUI_MAX_IMAGE_SIDE && height <= GENUI_MAX_IMAGE_SIDE &&
      width * height <= GENUI_MAX_IMAGE_PIXELS;
  }

  private releaseImage(): void {
    const pixel = this.imagePixel;
    this.imagePixel = undefined;
    if (pixel) void pixel.release().catch(() => {});
  }

  private async decodeImage(generation: number): Promise<void> {
    const info: GenUiImage = this.node.image;
    if (!info.data) {
      if (this.imageVisible && generation === this.imageGeneration) this.imageFailed = true;
      return;
    }
    this.imageFailed = false;
    this.releaseImage();
    try {
      const bytes = new util.Base64Helper().decodeSync(info.data);
      if (bytes.length !== info.bytes) throw new Error('image size');
      const source = image.createImageSource(bytes.buffer as ArrayBuffer);
      if (!source) throw new Error('image source');
      try {
        const metadata = await source.getImageInfo();
        const width = metadata.size.width;
        const height = metadata.size.height;
        if (width !== info.width || height !== info.height || !this.safeImageSize(width, height)) {
          throw new Error('image dimensions');
        }
        const scale = Math.min(1, GENUI_MAX_IMAGE_SIDE / Math.max(width, height));
        const pixel = await source.createPixelMap({
          desiredSize: {
            width: Math.max(1, Math.round(width * scale)),
            height: Math.max(1, Math.round(height * scale))
          }
        });
        if (!this.imageVisible || generation !== this.imageGeneration) {
          await pixel.release();
          return;
        }
        this.releaseImage();
        this.imagePixel = pixel;
        this.imageFailed = false;
      } finally {
        await source.release();
      }
    } catch {
      if (this.imageVisible && generation === this.imageGeneration) this.imageFailed = true;
    }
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

  @Builder
  private tableCellView(cell: GenUiCell, rowIndex: number) {
    Column() {
      if (cell.type === 'bar' && cell.hasValue) {
        Column({ space: 2 }) {
          Text(cell.text).fontSize(10).fontColor(palette(this.paletteId).ink).width('100%')
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          Progress({ value: cell.percent, total: 100, type: ProgressType.Linear }).width('100%').height(4)
        }.width('100%')
      } else if (cell.type === 'ring' && cell.hasValue) {
        Row({ space: 4 }) {
          Progress({ value: cell.percent, total: 100, type: ProgressType.Ring }).width(20).height(20)
          Text(cell.text).fontSize(10).fontColor(palette(this.paletteId).ink).layoutWeight(1)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.width('100%')
      } else if (cell.type === 'spark' && cell.spark.length >= 2) {
        Row({ space: 2 }) {
          ForEach(this.sparkHeights(cell), (height: number, index: number) => {
            Column().width(3).height(height).backgroundColor(palette(this.paletteId).accent).borderRadius(1)
          }, (height: number, index: number) => 'sp' + index + ':' + height)
        }.height(18).alignItems(VerticalAlign.Bottom)
      } else if (cell.type === 'badge') {
        Text(cell.text).fontSize(10).fontColor(palette(this.paletteId).ink)
          .padding({ left: 6, right: 6, top: 1, bottom: 1 }).borderRadius(10)
          .border({ width: 1, color: palette(this.paletteId).line })
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      } else {
        Text(cell.text).fontSize(11)
          .fontColor(cell.type === 'delta' ? this.deltaColor(cell) : palette(this.paletteId).ink)
          .width('100%').textAlign(cell.type === 'num' ? TextAlign.End : TextAlign.Start)
          .maxLines(this.node.wrap ? 6 : 1).textOverflow({ overflow: TextOverflow.Ellipsis })
          .wordBreak(WordBreak.BREAK_WORD).copyOption(CopyOptions.LocalDevice)
      }
    }.width(TABLE_CELL_WIDTH).padding(6).alignItems(HorizontalAlign.Start)
      .border({ width: { right: 1, bottom: 1 }, color: palette(this.paletteId).line })
      .backgroundColor(rowIndex < 0 ? palette(this.paletteId).bg2 : Color.Transparent)
  }

  @Builder
  private chartLabelsView() {
    Row() {
      ForEach(this.chartLabels(), (label: GenUiChartLabel, index: number) => {
        Text(label.label).fontSize(9).fontColor(palette(this.paletteId).muted).layoutWeight(1)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).textAlign(TextAlign.Center)
      }, (label: GenUiChartLabel, index: number) => 'cl' + index + ':' + label.label)
    }.width(CHART_WIDTH)
  }

  @Builder
  private legendView() {
    Column({ space: 3 }) {
      ForEach(this.legendItems(), (item: GenUiLegend, index: number) => {
        Row({ space: 5 }) {
          Column().width(8).height(8).borderRadius(4).backgroundColor(item.color)
          Text(item.label).fontSize(10).fontColor(palette(this.paletteId).muted).layoutWeight(1)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          if (item.value) {
            Text(item.value).fontSize(10).fontColor(palette(this.paletteId).ink).maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.width('100%')
      }, (item: GenUiLegend, index: number) => 'lg' + index + ':' + item.label + ':' + item.value)
    }.width('100%')
  }

  @Builder
  private barChart() {
    Column({ space: 4 }) {
      Stack({ alignContent: Alignment.TopStart }) {
        ForEach(this.gridYs(), (y: number, index: number) => {
          Line().startPoint([0, y]).endPoint([CHART_WIDTH, y])
            .stroke(palette(this.paletteId).line).strokeWidth(1)
            .width(CHART_WIDTH).height(CHART_HEIGHT)
        }, (y: number, index: number) => 'gy' + index)
        ForEach(this.verticalBars(), (bar: GenUiBar, index: number) => {
          Column().width(bar.width).height(bar.height).backgroundColor(bar.color).borderRadius(1)
            .position({ x: bar.x, y: bar.y })
        }, (bar: GenUiBar, index: number) => 'vb' + index + ':' + bar.x + ':' + bar.y)
      }.width(CHART_WIDTH).height(CHART_HEIGHT)
      this.chartLabelsView()
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private lineChart() {
    Column({ space: 4 }) {
      Stack({ alignContent: Alignment.TopStart }) {
        ForEach(this.gridYs(), (y: number, index: number) => {
          Line().startPoint([0, y]).endPoint([CHART_WIDTH, y])
            .stroke(palette(this.paletteId).line).strokeWidth(1)
            .width(CHART_WIDTH).height(CHART_HEIGHT)
        }, (y: number, index: number) => 'ly' + index)
        ForEach(this.lineSegments(), (segment: GenUiLineSegment, index: number) => {
          Line().startPoint([segment.x1, segment.y1]).endPoint([segment.x2, segment.y2])
            .stroke(segment.color).strokeWidth(2).width(CHART_WIDTH).height(CHART_HEIGHT)
        }, (segment: GenUiLineSegment, index: number) => 'ls' + index + ':' + segment.x1 + ':' + segment.y1)
        ForEach(this.lineDots(), (dot: GenUiDot, index: number) => {
          Column().width(5).height(5).borderRadius(2.5).backgroundColor(dot.color)
            .position({ x: dot.x - 2.5, y: dot.y - 2.5 })
        }, (dot: GenUiDot, index: number) => 'ld' + index + ':' + dot.x + ':' + dot.y)
      }.width(CHART_WIDTH).height(CHART_HEIGHT)
      this.chartLabelsView()
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private horizontalChart() {
    Column({ space: 3 }) {
      ForEach(this.horizontalBars(), (row: GenUiHBar, index: number) => {
        Row({ space: 6 }) {
          Text(row.label).fontSize(9).fontColor(palette(this.paletteId).muted).width(H_LABEL_WIDTH)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          Stack({ alignContent: Alignment.TopStart }) {
            Column().width(H_PLOT_WIDTH).height(8).backgroundColor(palette(this.paletteId).bg2).borderRadius(4)
            Column().width(row.width).height(8).backgroundColor(row.color).borderRadius(4)
              .position({ x: row.x, y: 0 })
          }.width(H_PLOT_WIDTH).height(8)
          Text(row.value).fontSize(9).fontColor(palette(this.paletteId).ink).width(H_VALUE_WIDTH)
            .textAlign(TextAlign.End).maxLines(1)
        }.width('100%').alignItems(VerticalAlign.Center)
      }, (row: GenUiHBar, index: number) => 'hb' + index + ':' + row.label + ':' + row.value)
    }.width('100%')
  }

  @Builder
  private donutChart() {
    Row() {
      Stack({ alignContent: Alignment.Center }) {
        ForEach(this.donutArcs(), (arc: GenUiDonutArc, index: number) => {
          Path().commands(arc.command).fill(Color.Transparent).stroke(arc.color).strokeWidth(24)
            .width(160).height(160)
        }, (arc: GenUiDonutArc, index: number) => 'da' + index + ':' + arc.command)
        Column({ space: 0 }) {
          Text(String(this.donutTotal())).fontSize(18).fontWeight(FontWeight.Bold)
            .fontColor(palette(this.paletteId).ink).width(120).textAlign(TextAlign.Center)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          Text('合计').fontSize(9).fontColor(palette(this.paletteId).muted)
        }
      }.width(160).height(160)
    }.width('100%').justifyContent(FlexAlign.Center)
  }

  @Builder
  private imageView() {
    Column({ space: 6 }) {
      if (this.imagePixel) {
        Image(this.imagePixel).width('100%').constraintSize({ maxHeight: 360 })
          .objectFit(ImageFit.Contain).borderRadius(8)
          .accessibilityText(this.node.label || '图片')
      } else if (this.imageFailed) {
        Row({ space: 6 }) {
          Text('图片无法预览 / Image unavailable').fontSize(12).fontColor(palette(this.paletteId).muted)
          Text('（仅支持本地内嵌安全位图）').fontSize(11).fontColor(palette(this.paletteId).textDisabled)
        }.width('100%')
      } else {
        Row({ space: 6 }) {
          LoadingProgress().width(20).height(20).color(palette(this.paletteId).accent)
          Text('正在解码图片…').fontSize(12).fontColor(palette(this.paletteId).muted)
        }.width('100%')
      }
      if (this.node.subtitle) {
        Text(this.node.subtitle).fontSize(12).fontColor(palette(this.paletteId).muted).width('100%')
          .wordBreak(WordBreak.BREAK_WORD)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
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
    } else if (this.node.kind === 'table') {
      Column({ space: 8 }) {
        if (this.node.title) {
          Text(this.node.title).fontSize(15).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink)
            .width('100%').wordBreak(WordBreak.BREAK_WORD)
        }
        Scroll() {
          Column({ space: 0 }) {
            Row() {
              ForEach(this.node.headers, (header: string, index: number) => {
                Text(header).fontSize(11).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink)
                  .width(TABLE_CELL_WIDTH).padding(6).backgroundColor(palette(this.paletteId).bg2)
                  .border({ width: { right: 1, bottom: 1 }, color: palette(this.paletteId).line })
                  .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
                  .wordBreak(WordBreak.BREAK_WORD)
              }, (header: string, index: number) => 'th' + index + ':' + header)
            }
            ForEach(this.node.rows, (row: GenUiTableRow, rowIndex: number) => {
              Row() {
                ForEach(row.cells, (cell: GenUiCell, columnIndex: number) => {
                  this.tableCellView(cell, rowIndex)
                }, (cell: GenUiCell, columnIndex: number) =>
                  'td' + rowIndex + ':' + columnIndex + ':' + cell.type + ':' + cell.text)
              }
            }, (row: GenUiTableRow, rowIndex: number) => 'tr' + rowIndex + ':' + row.cells.length)
            if (this.node.total) {
              Row() {
                ForEach(this.node.totalRow, (cell: GenUiCell, index: number) => {
                  this.tableCellView(cell, -1)
                }, (cell: GenUiCell, index: number) => 'tf' + index + ':' + cell.text)
              }
            }
          }.width(this.tableWidth()).alignItems(HorizontalAlign.Start)
        }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto).width('100%')
      }.width('100%').alignItems(HorizontalAlign.Start)
    } else if (this.node.kind === 'tabs') {
      Column({ space: 8 }) {
        if (this.node.title) {
          Text(this.node.title).fontSize(15).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink)
            .width('100%').wordBreak(WordBreak.BREAK_WORD)
        }
        Scroll() {
          Row({ space: 6 }) {
            ForEach(this.node.items, (tab: GenUiNode, index: number) => {
              Button(this.tabLabel(index)).type(ButtonType.Normal).height(30)
                .constraintSize({ minWidth: 44 }).borderRadius(8).fontSize(12)
                .padding({ left: 10, right: 10 })
                .backgroundColor(index === this.activeTabIndex()
                  ? palette(this.paletteId).accentSoft : Color.Transparent)
                .fontColor(index === this.activeTabIndex()
                  ? palette(this.paletteId).accentText : palette(this.paletteId).muted)
                .border({
                  width: 1,
                  color: index === this.activeTabIndex()
                    ? palette(this.paletteId).accentLine : palette(this.paletteId).line
                })
                .onClick(() => { this.activeTab = index; })
            }, (tab: GenUiNode, index: number) => 'tab' + index + ':' + tab.label + ':' + tab.items.length)
          }
        }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%')
        if (this.node.items.length) {
          Column({ space: 8 }) {
            ForEach(this.node.items[this.activeTabIndex()].items, (child: GenUiNode, index: number) => {
              GenUiBlock({ node: child, depth: this.depth + 1 })
            }, (child: GenUiNode, index: number) =>
              this.childKey('t' + this.activeTabIndex() + 'c', child, index))
          }.width('100%').alignItems(HorizontalAlign.Start)
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    } else if (this.node.kind === 'chart') {
      Column({ space: 6 }) {
        if (this.node.title) {
          Text(this.node.title).fontSize(15).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink)
            .width('100%').wordBreak(WordBreak.BREAK_WORD)
        }
        if (this.node.chartKind === 'donut') {
          this.donutChart()
        } else if (this.node.horizontal) {
          this.horizontalChart()
        } else if (this.node.chartKind === 'line') {
          this.lineChart()
        } else {
          this.barChart()
        }
        if (this.legendItems().length) this.legendView()
      }.width('100%').alignItems(HorizontalAlign.Start)
    } else if (this.node.kind === 'image') {
      this.imageView()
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
      node.value + ':' + node.items.length + ':' + node.pairs.length + ':' + node.rows.length + ':' +
      node.series.length + ':' + node.image.fingerprint + ':' + node.headers.length;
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
