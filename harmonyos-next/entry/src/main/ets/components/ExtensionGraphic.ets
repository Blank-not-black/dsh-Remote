import { FONT, PALETTE_KEY, palette } from '../services/Appearance';
import type { ExtensionPlot } from '../services/ToolExtensions';
import { UiChip } from './UiKit';

@Component
export struct ExtensionGraphic {
  @StorageProp(PALETTE_KEY) @Watch('draw') private paletteId: string = '';
  plot: ExtensionPlot = { width: 1, height: 1, marks: [], labels: [] };
  title: string = '';
  index: number = 0;
  @State private details: boolean = false;
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));

  private color(raw: ResourceColor, fallback: string): string {
    if (typeof raw === 'string') return raw;
    if (typeof raw === 'number') return '#' + (raw & 0xffffff).toString(16).padStart(6, '0');
    try {
      const value = this.getUIContext().getHostContext()?.resourceManager.getColorSync(raw.id);
      if (value !== undefined) return '#' + (value & 0xffffff).toString(16).padStart(6, '0');
    } catch {}
    return fallback;
  }

  private ink(key: string): string {
    const p = palette(this.paletteId);
    if (key.startsWith('#')) return key;
    if (key === '$success') return '#249B73';
    if (key === '$warning') return '#D28A31';
    if (key === '$danger' || key === '$error') return this.color(p.error, '#E05C59');
    if (key === '$text') return this.color(p.ink, '#656D76');
    if (key === '$background') return this.color(p.canvas, '#FCFCFC');
    if (key === '$surface') return this.color(p.surface, '#EFEFEF');
    if (key === '$divider') return this.color(p.line, '#8592A2');
    if (key === '$surfaceAlt' || key === '$surfaceVariant') return this.color(p.accentSoft, '#B4D9EC');
    if (key === '$secondaryText' || key === '$muted') return this.color(p.muted, '#909090');
    if (key === '$onPrimary') return this.color(p.onAccent, '#FFFFFF');
    return this.color(p.accentText, '#397ABB');
  }

  private draw(): void {
    const ctx = this.ctx;
    const w = ctx.width;
    const h = ctx.height;
    if (!w || !h) return;
    const scale = Math.min(w / this.plot.width, h / this.plot.height);
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate((w - this.plot.width * scale) / 2, (h - this.plot.height * scale) / 2);
    ctx.scale(scale, scale);
    for (const mark of this.plot.marks) {
      if (mark.kind === 'line') {
        ctx.strokeStyle = this.ink(mark.color);
        ctx.lineWidth = mark.width;
        ctx.beginPath();
        ctx.moveTo(mark.x, mark.y);
        ctx.lineTo(mark.a, mark.b);
        ctx.stroke();
      } else {
        ctx.fillStyle = this.ink(mark.color);
        if (mark.kind === 'circle') {
          ctx.beginPath();
          ctx.arc(mark.x, mark.y, mark.a, 0, Math.PI * 2);
          ctx.fill();
        } else ctx.fillRect(mark.x, mark.y, mark.a, mark.b);
      }
    }
    ctx.restore();
  }

  build() {
    Column({ space: 8 }) {
      if (this.title) {
        Text(this.title).fontSize(FONT.body).fontWeight(600).fontColor(palette(this.paletteId).ink)
      }
      Canvas(this.ctx).onReady(() => this.draw()).width('100%')
        .aspectRatio(Math.min(6, Math.max(1, this.plot.width / this.plot.height)))
        .accessibilityText(this.title).id('ext_chart_' + this.index)
      if (this.plot.labels.length > 0) {
        Row() {
          Text(this.plot.labels[0]).fontSize(FONT.meta).fontColor(palette(this.paletteId).muted).layoutWeight(1)
          if (this.plot.labels.length > 1) {
            Text(this.plot.labels[this.plot.labels.length - 1]).fontSize(FONT.meta)
              .fontColor(palette(this.paletteId).muted).textAlign(TextAlign.End).layoutWeight(1)
          }
        }.width('100%')
        UiChip({ label: this.details ? '收起' : '查看数据', viewId: 'ext_plot_' + this.index,
          onTap: () => { this.details = !this.details; } })
        if (this.details) {
          Text(this.plot.labels.join('\n')).fontSize(FONT.body).fontColor(palette(this.paletteId).ink)
        }
      }
    }.padding(14).width('100%').alignItems(HorizontalAlign.Start).borderRadius(16)
      .backgroundColor(palette(this.paletteId).surface)
  }
}
