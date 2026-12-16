// 多设备 / 字体放大 / 横竖屏的纯布局计算。
//
// 这里不 import ArkUI、不读窗口或资源：所有入参都是 vp 与系统字体缩放倍数，
// 页面只负责把 onSizeChange / Configuration.fontSizeScale 传进来。这样 Node 内置测试
// （tests/harmonyos-adaptive-layout.test.js）可以直接执行真实源码校验边界值，
// 不需要模拟器；设备上的实际观感仍需真机确认。
//
// 断点与 docs/harmonyos-ui-parity.md 的约定保持一致：≥600vp 分栏（宽屏左侧入口栏 + 会话列表/对话两栏），
// 840vp 以上再放宽内容与列表上限。所有下限/上限都做 normalize，0、负数、NaN 都退回手机基准，
// 避免首帧 onSizeChange 尚未触发时出现 0 宽、负 padding 或百分比越界。

export const WIDE_LAYOUT_WIDTH = 600;
export const EXPANDED_LAYOUT_WIDTH = 840;
export const COMPACT_LAYOUT_WIDTH = 380;
export const COMPACT_LAYOUT_HEIGHT = 480;
export const MIN_FONT_SCALE = 0.8;
export const MAX_FONT_SCALE = 2;

// 首帧没有尺寸时的参考视口（390vp 设计宽度）：只用于算百分比与断点，不会写回页面状态。
const REFERENCE_WIDTH = 390;
const REFERENCE_HEIGHT = 844;

export type LayoutClass = 'compact' | 'medium' | 'expanded';
export type LayoutOrientation = 'portrait' | 'landscape';

export interface LayoutMetrics {
  // 归一后的真实视口（首帧可能为 0，此时按参考视口算分类）。
  width: number;
  height: number;
  fontScale: number;
  size: LayoutClass;
  orientation: LayoutOrientation;
  // ≥600vp：左侧入口栏 + 会话列表/对话分栏（会话列表是目录，右边是详情）。
  split: boolean;
  rail: boolean;
  compactWidth: boolean;
  compactHeight: boolean;
  // 单页内容上限（会话 / 更多 / 文件 / 设置列表），宽屏不铺满整块平板。
  contentMaxWidth: number;
  formMaxWidth: number;
  pagePadding: number;
  gutter: number;
  railWidth: number;
  dockHeight: number;
  composerMaxHeight: number;
  // 会话分栏左栏：宽度用百分比，再夹在 min/max 之间，窄屏/横屏都不会把详情挤没。
  catalogWidth: string;
  catalogMinWidth: number;
  catalogMaxWidth: number;
  // 顶栏品牌区宽度：窄屏 + 大字体时给连接胶囊与插件按钮让位，长主机名仍单行省略。
  brandMaxWidth: number;
  // 皮肤预览（外观页）在矮屏/大字体下的舞台与滚动上限，保证底部按钮仍可见。
  previewStageHeight: number;
  previewScrollLimit: number;
  artworkMaxWidth: number;
  artworkMaxHeight: number;
  // 主机文件名/路径行按字体放大后允许的行数（长文件名不再只有一行）。
  fileTitleLines: number;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

// 视口长度：非法值按 0 处理，页面可以据此判断「还没拿到尺寸」。
export function normalizeLength(value?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 100) / 100;
}

// 系统字体缩放：未配置/异常回退 1；下限 0.8、上限 2.0（再大固定高度控件必然裁切）。
export function normalizeFontScale(value?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 1;
  return Math.round(clamp(value, MIN_FONT_SCALE, MAX_FONT_SCALE) * 100) / 100;
}

export function classifyLayout(width?: number, height?: number): LayoutClass {
  const value = normalizeLength(width);
  const normalizedHeight = normalizeLength(height);
  const tall = normalizedHeight > 0 ? normalizedHeight : REFERENCE_HEIGHT;
  // 840vp 以上且高度足够才当平板（expanded）；844×390 的横屏手机仍是 medium，
  // 否则会把手机横屏误判成大平板，列表与字体比例一起放大。
  if (value >= EXPANDED_LAYOUT_WIDTH && tall >= 600) return 'expanded';
  if (value >= WIDE_LAYOUT_WIDTH) return 'medium';
  return 'compact';
}

export function layoutOrientation(width?: number, height?: number): LayoutOrientation {
  const w = normalizeLength(width);
  const h = normalizeLength(height);
  if (w <= 0 || h <= 0) return 'portrait';
  return w > h ? 'landscape' : 'portrait';
}

export function computeLayoutMetrics(width?: number, height?: number, fontScale?: number): LayoutMetrics {
  const w = normalizeLength(width);
  const h = normalizeLength(height);
  const scale = normalizeFontScale(fontScale);
  const effectiveWidth = w > 0 ? w : REFERENCE_WIDTH;
  const effectiveHeight = h > 0 ? h : REFERENCE_HEIGHT;
  const size = classifyLayout(effectiveWidth, effectiveHeight);
  const orientation = layoutOrientation(effectiveWidth, effectiveHeight);
  const split = effectiveWidth >= WIDE_LAYOUT_WIDTH;
  const compactWidth = effectiveWidth < COMPACT_LAYOUT_WIDTH;
  const compactHeight = effectiveHeight < COMPACT_LAYOUT_HEIGHT;
  const expanded = size === 'expanded';
  const hugeFont = scale >= 1.6;

  const pagePadding = size === 'compact' ? 12 : expanded ? 20 : 16;
  const contentMaxWidth = expanded ? 880 : size === 'medium' ? 780 : 720;

  return {
    width: w,
    height: h,
    fontScale: scale,
    size: size,
    orientation: orientation,
    split: split,
    rail: split,
    compactWidth: compactWidth,
    compactHeight: compactHeight,
    contentMaxWidth: contentMaxWidth,
    formMaxWidth: expanded ? 640 : 560,
    pagePadding: pagePadding,
    gutter: pagePadding,
    railWidth: expanded ? 92 : 84,
    // 横屏手机的可用高度很小：dock 收一点，但仍保留 24 图标 + 11sp 文字的触控面积。
    dockHeight: compactHeight ? 56 : 60,
    // 横屏 + 软键盘再上抬时，输入框不再固定吃到 120vp，给消息区留出空间。
    composerMaxHeight: compactHeight ? 84 : hugeFont ? 100 : 120,
    catalogWidth: split ? (expanded ? '36%' : '46%') : '100%',
    catalogMinWidth: split ? 260 : 0,
    catalogMaxWidth: expanded ? 420 : 360,
    brandMaxWidth: compactWidth ? 104 : expanded ? 200 : 150,
    // 外观页预览：矮屏/大字体把 280 的舞台降到 140–220，Scroll 同步收口，底部按钮不会被 sheet 裁掉。
    previewStageHeight: compactHeight ? 140 : hugeFont ? 220 : 280,
    previewScrollLimit: compactHeight ? 180 : hugeFont ? 260 : 336,
    artworkMaxWidth: compactWidth ? 360 : expanded ? 640 : 520,
    artworkMaxHeight: compactHeight ? 300 : 720,
    fileTitleLines: fileTitleLines(scale)
  };
}

// 供文件页/设置行单独取行数（不必构造完整 metrics）。
export function fileTitleLines(fontScale?: number): number {
  const scale = normalizeFontScale(fontScale);
  if (scale >= 1.6) return 4;
  if (scale >= 1.3) return 3;
  return 2;
}

// 长文本最多显示几行：基础行数随字体放大适度增加，但不超过 3 倍，避免一张卡吃掉整屏。
export function readableLines(base: number, fontScale?: number): number {
  const lines = Math.max(1, Math.round(base));
  const scale = normalizeFontScale(fontScale);
  return clamp(Math.ceil(lines * Math.max(1, scale)), lines, lines * 3);
}
