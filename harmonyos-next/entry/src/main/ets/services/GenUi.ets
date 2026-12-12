/**
 * DSH UI（GenUI）只读子集的解析器。
 *
 * 输入是模型消息里围栏语言为 `dsh-ui` / `json dsh-ui` / `dsh-ui json` 的 JSON 规格，
 * 也就是不可信数据。这里只做「JSON -> 纯数据节点」的转换：
 * - 不执行脚本，不读取 URL/文件，不产生任何网络或设备动作；
 * - 只用系统 ArkUI 组件渲染调用方拿到的节点（见 components/GenUiView.ets）；
 * - 无法识别的组件、条件显示和数据转换保留原文，交给渲染器回退；
 * - 结构非法、超出预算时整段回退原文。
 *
 * 组件范围与 public/genui.js 的只读子集对齐：文本、卡片、列表、状态、表格、
 * 标签页、基础图表（bars/line/donut）与内嵌位图。图片只接受严格校验的
 * `data:image/(png|jpeg|gif|webp);base64,...`，不读取远程 URL、文件或脚本。
 * 表格排序、行详情、图片 compare、HTML 预览与动作回传仍不支持，见
 * docs/genui-harmonyos.md。
 */

/** 单个代码块上限，与 Web 端 md.js 的围栏富内容阈值一致。 */
export const GENUI_LIMIT = 200000;
/** 组件数量上限，与 Web 端一致。 */
export const GENUI_MAX_NODES = 240;
/** 嵌套层级上限，与 Web 端一致。 */
export const GENUI_MAX_DEPTH = 12;
/** 列表、时间线、步骤的最大条目数。 */
export const GENUI_MAX_LIST = 100;
/** 键值对最大条目数。 */
export const GENUI_MAX_PAIRS = 60;
/** 单个文本字段的最大字符数，避免长输出拖慢 ArkUI 排版。 */
export const GENUI_MAX_TEXT = 4000;
/** 回退原文（未支持组件的 JSON）最大字符数。 */
export const GENUI_MAX_SOURCE = 2000;
/** 网格列数上限。 */
export const GENUI_MAX_COLUMNS = 4;
/** 表格行、列与单元格总预算（Web 为 200 行/30 列；单元格另设总上限）。 */
export const GENUI_MAX_TABLE_ROWS = 200;
export const GENUI_MAX_TABLE_COLUMNS = 30;
export const GENUI_MAX_TABLE_CELLS = 2000;
/** 标签页最大数量（与 Web 一致）。 */
export const GENUI_MAX_TABS = 30;
/** 图表系列与每个系列的分类上限（与 Web 一致）。 */
export const GENUI_MAX_CHART_SERIES = 6;
export const GENUI_MAX_CHART_POINTS = 100;
/** 单个表格单元格文本上限。 */
export const GENUI_MAX_CELL_TEXT = 500;
/** 内嵌图片：解码前字节数、边长与像素总量上限。 */
export const GENUI_MAX_IMAGE_BYTES = 96 * 1024;
export const GENUI_MAX_IMAGE_SIDE = 1024;
export const GENUI_MAX_IMAGE_PIXELS = 1024 * 1024;

export interface GenUiPair {
  key: string;
  value: string;
}

export interface GenUiCell {
  /** text / num / delta / bar / badge / spark / ring / index */
  type: string;
  text: string;
  value: number;
  hasValue: boolean;
  /** bar/ring 的百分比（0-100）。 */
  percent: number;
  /** spark 单元格解析出的数值。 */
  spark: number[];
}

export interface GenUiTableRow {
  cells: GenUiCell[];
}

export interface GenUiChartPoint {
  label: string;
  value: number;
  /** 严格校验过的 #rgb/#rrggbb，缺省时由渲染器取主题色。 */
  color: string;
}

export interface GenUiChartSeries {
  label: string;
  color: string;
  points: GenUiChartPoint[];
}

export interface GenUiImage {
  mediaType: string;
  /** 严格校验的 base64 负载，不含 data: 前缀。 */
  data: string;
  width: number;
  height: number;
  bytes: number;
  /** 内容指纹，仅用于 ArkUI ForEach 的稳定 key。 */
  fingerprint: string;
}

export interface GenUiNode {
  /** text / card / row / col / grid / list / item / keyvalue / stat / badge / progress /
   * callout / code / divider / spacer / table / tabs / chart / image / unsupported */
  kind: string;
  title: string;
  text: string;
  label: string;
  value: string;
  delta: string;
  subtitle: string;
  /** 文本标题级别：1-3 对应 Markdown 的 h1-h3，0 为正文。 */
  level: number;
  /** row / col / grid 的列数（1-4）。 */
  columns: number;
  /** 进度百分比（0-100），hasPercent 为 false 时不显示。 */
  percent: number;
  /** 进度目标百分比，hasTarget 为 false 时不显示。 */
  target: number;
  hasPercent: boolean;
  hasTarget: boolean;
  /** 进度样式（linear 以外按线性绘制）。 */
  variant: string;
  /** 未支持组件的原因。 */
  reason: string;
  items: GenUiNode[];
  pairs: GenUiPair[];
  /** table：列标题、数据行与合计行。 */
  headers: string[];
  rows: GenUiTableRow[];
  totalRow: GenUiCell[];
  total: boolean;
  wrap: boolean;
  /** chart：bars / line / donut 与数据系列。 */
  chartKind: string;
  series: GenUiChartSeries[];
  horizontal: boolean;
  stacked: boolean;
  /** image：只在严格校验通过后填充。 */
  image: GenUiImage;
}

export interface GenUiDocument {
  /** false 表示整段回退原文，调用方应显示 source。 */
  ok: boolean;
  /** 回退原因（ok 为 true 时为空）。 */
  reason: string;
  title: string;
  nodes: GenUiNode[];
  /** 原始围栏内容，用于回退与「复制原文」。 */
  source: string;
}

function emptyImage(): GenUiImage {
  return { mediaType: '', data: '', width: 0, height: 0, bytes: 0, fingerprint: '' };
}

export const GENUI_EMPTY_NODE: GenUiNode = {
  kind: 'spacer', title: '', text: '', label: '', value: '', delta: '', subtitle: '',
  level: 0, columns: 2, percent: 0, target: 0, hasPercent: false, hasTarget: false,
  variant: '', reason: '', items: [], pairs: [], headers: [], rows: [], totalRow: [],
  total: false, wrap: false, chartKind: '', series: [], horizontal: false, stacked: false,
  image: emptyImage()
};

export function emptyGenUiDocument(): GenUiDocument {
  return { ok: false, reason: '', title: '', nodes: [], source: '' };
}

/** 围栏语言是否属于 DSH UI 只读预览。 */
export function isGenUiLanguage(language: string): boolean {
  if (typeof language !== 'string') return false;
  const normalized = language.trim().toLowerCase();
  return normalized === 'dsh-ui' || normalized === 'json dsh-ui' || normalized === 'dsh-ui json';
}

/**
 * 已解析的 Markdown 围栏是否属于 DSH UI 只读预览。
 *
 * `services/Markdown.ets` 的 `language` 只取 info 的第一个词，`json dsh-ui` 会变成 `json`，
 * 只看 `language` 会漏掉这种合法写法；`public/md.js` 判定的是完整 info。所以这里优先用完整
 * info 精确匹配三种写法（`dsh-ui extra` 这类多余内容不算），info 缺失时才回退到 language。
 */
export function isGenUiFence(language: string, info: string): boolean {
  const full = typeof info === 'string' ? info.trim() : '';
  if (full) return isGenUiLanguage(full);
  return typeof language === 'string' ? isGenUiLanguage(language) : false;
}

interface RawPair {
  key?: Object;
  value?: Object;
}

interface RawChartPoint {
  label?: Object;
  value?: Object;
  color?: Object;
}

interface RawChartSeries {
  label?: Object;
  color?: Object;
  data?: Object;
}

interface RawTab {
  label?: Object;
  items?: Object;
  content?: Object;
}

interface RawNode {
  type?: Object;
  title?: Object;
  label?: Object;
  text?: Object;
  content?: Object;
  body?: Object;
  items?: Object;
  steps?: Object;
  pairs?: Object;
  size?: Object;
  variant?: Object;
  value?: Object;
  valueLabel?: Object;
  target?: Object;
  delta?: Object;
  subtitle?: Object;
  cols?: Object;
  columns?: Object;
  headers?: Object;
  rows?: Object;
  data?: Object;
  types?: Object;
  total?: Object;
  wrap?: Object;
  details?: Object;
  tabs?: Object;
  kind?: Object;
  series?: Object;
  palette?: Object;
  horizontal?: Object;
  stacked?: Object;
  src?: Object;
  alt?: Object;
  caption?: Object;
  when?: Object;
  filter?: Object;
  sortField?: Object;
  name?: Object;
  desc?: Object;
  time?: Object;
  code?: Object;
}

// All nested cards and tabs share the same render budget. Otherwise many small
// specs could multiply the per-table limits or retain hundreds of PixelMaps.
interface Counter {
  cells: number;
  points: number;
  pixels: number;
  count: number;
  overflow: boolean;
}

interface InlineImageResult {
  ok: boolean;
  reason: string;
  image: GenUiImage;
}

function newNode(kind: string): GenUiNode {
  return {
    kind: kind, title: '', text: '', label: '', value: '', delta: '', subtitle: '',
    level: 0, columns: 2, percent: 0, target: 0, hasPercent: false, hasTarget: false,
    variant: '', reason: '', items: [], pairs: [], headers: [], rows: [], totalRow: [],
    total: false, wrap: false, chartKind: '', series: [], horizontal: false, stacked: false,
    image: emptyImage()
  };
}

function present(value: Object | undefined): boolean {
  return value !== undefined && value !== null;
}

function isRecord(value: Object | undefined): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asArray(value: Object | undefined): Object[] {
  return Array.isArray(value) ? value as Object[] : [];
}

function clip(text: string, limit: number): string {
  return text.length > limit ? text.slice(0, limit) + '…' : text;
}

/** 把 JSON 标量转成展示文本；对象和数组返回空串，避免误渲染结构。 */
function readText(value: Object | undefined): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function readFlag(value: Object | undefined): boolean {
  return typeof value === 'boolean' ? value : false;
}

/** 与 Web 的 numeric() 对齐：支持货币前缀、千分位、% 与 k/m/b/万/亿。 */
function readNumber(value: Object | undefined, fallback: number): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) && Math.abs(value) <= 1e12 ? value : fallback;
  }
  if (typeof value === 'string') {
    let text = value.trim().replace(/^[¥$€£]/, '').replace(/%$/, '');
    if (!text) return fallback;
    let factor = 1;
    const unit = text.slice(-1).toLowerCase();
    if ('kmb万亿'.includes(unit)) {
      if (unit === 'k') factor = 1e3;
      else if (unit === 'm') factor = 1e6;
      else if (unit === 'b') factor = 1e9;
      else if (unit === '万') factor = 1e4;
      else factor = 1e8;
      text = text.slice(0, -1);
    }
    if (!text.trim()) return fallback;
    const parsed = Number(text.replace(/[,，\s]/g, '')) * factor;
    return Number.isFinite(parsed) && Math.abs(parsed) <= 1e12 ? parsed : fallback;
  }
  return fallback;
}

function jsonText(value: Object | undefined): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  try {
    const text = JSON.stringify(value);
    return typeof text === 'string' ? text : '';
  } catch {
    return '';
  }
}

/** 组件原文，用于未支持/回退展示；超长截断，避免长输出拖慢界面。 */
function sourceText(value: Object | undefined): string {
  return clip(jsonText(value), GENUI_MAX_SOURCE);
}

function failedDocument(text: string, reason: string): GenUiDocument {
  return { ok: false, reason: reason, title: '', nodes: [], source: text };
}

function unsupportedNode(raw: Object | undefined, reason: string): GenUiNode {
  const node = newNode('unsupported');
  node.reason = clip(reason, 200);
  node.text = sourceText(raw);
  return node;
}

function clampColumns(value: number): number {
  const rounds = Math.floor(value);
  return Math.max(1, Math.min(GENUI_MAX_COLUMNS, Number.isFinite(rounds) ? rounds : 2));
}

function tableText(value: Object | undefined): string {
  const text = readText(value);
  if (text) return clip(text, GENUI_MAX_CELL_TEXT);
  if (isRecord(value) || Array.isArray(value)) return clip(sourceText(value), 200);
  return '';
}

function safeColor(value: Object | undefined): string {
  const text = readText(value).trim();
  return /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(text) ? text : '';
}

function parseSpark(text: string): number[] {
  const parts = text.split(/[\s,;]+/);
  const values: number[] = [];
  for (const part of parts) {
    if (!part) continue;
    const value = Number(part);
    if (!Number.isFinite(value) || Math.abs(value) > 1e12) return [];
    values.push(value);
    if (values.length > GENUI_MAX_CHART_POINTS) return [];
  }
  return values.length >= 2 ? values : [];
}

function makeTableCell(type: string, text: string, rawValue: Object | undefined, rowIndex: number): GenUiCell {
  const cell: GenUiCell = {
    type: type, text: clip(text, GENUI_MAX_CELL_TEXT), value: 0, hasValue: false, percent: 0, spark: []
  };
  if (type === 'index') {
    cell.text = String(rowIndex + 1);
    return cell;
  }
  const numeric = readNumber(rawValue, NaN);
  cell.hasValue = Number.isFinite(numeric);
  if (cell.hasValue) {
    cell.value = numeric;
    cell.percent = Math.max(0, Math.min(100, numeric));
  }
  if (type === 'spark') {
    cell.spark = parseSpark(cell.text);
    cell.hasValue = false;
  }
  return cell;
}

function tableTotalRow(headers: string[], types: string[], rows: GenUiTableRow[]): GenUiCell[] {
  const out: GenUiCell[] = [];
  for (let column = 0; column < headers.length; column++) {
    if (column === 0) {
      out.push(makeTableCell('text', '合计 / Total', undefined, 0));
      continue;
    }
    const type = types[column];
    if (type === 'index' || type === 'spark' || type === 'ring' || type === 'bar') {
      out.push(makeTableCell('text', '', undefined, 0));
      continue;
    }
    let sum = 0;
    let ok = rows.length > 0;
    for (const row of rows) {
      const cell = row.cells[column];
      if (!cell.hasValue) {
        ok = false;
        break;
      }
      sum += cell.value;
      if (!Number.isFinite(sum) || Math.abs(sum) > 1e12) {
        ok = false;
        break;
      }
    }
    if (ok) {
      const text = String(Number(sum.toPrecision(12)));
      out.push(makeTableCell('num', text, sum, 0));
    } else {
      out.push(makeTableCell('text', '', undefined, 0));
    }
  }
  return out;
}

function parseTable(raw: RawNode): GenUiNode {
  const columnsValue = present(raw.columns) ? raw.columns : raw.headers;
  const rowsValue = present(raw.rows) ? raw.rows : raw.data;
  const columnValues = asArray(columnsValue);
  const rowValues = asArray(rowsValue);
  if (!columnValues.length) return unsupportedNode(raw, 'table shape/types');
  if (columnValues.length > GENUI_MAX_TABLE_COLUMNS || rowValues.length > GENUI_MAX_TABLE_ROWS ||
    rowValues.length * columnValues.length > GENUI_MAX_TABLE_CELLS) {
    return unsupportedNode(raw, 'table size limit');
  }
  const headers: string[] = [];
  for (const value of columnValues) headers.push(clip(tableText(value), 120));
  const allowedTypes = ['text', 'num', 'delta', 'bar', 'badge', 'spark', 'ring', 'index'];
  const typeValues = asArray(raw.types);
  const types: string[] = [];
  for (const value of typeValues) {
    if (typeof value !== 'string' || !allowedTypes.includes(value)) {
      return unsupportedNode(raw, 'table shape/types');
    }
  }
  for (let column = 0; column < headers.length; column++) {
    const value = typeValues[column];
    types.push(typeof value === 'string' ? value : 'text');
  }
  if (asArray(raw.details).length) return unsupportedNode(raw, 'table details');
  const rows: GenUiTableRow[] = [];
  for (let rowIndex = 0; rowIndex < rowValues.length; rowIndex++) {
    const rowValue = rowValues[rowIndex];
    if (!Array.isArray(rowValue)) return unsupportedNode(raw, 'table shape/types');
    const values = rowValue as Object[];
    const cells: GenUiCell[] = [];
    for (let column = 0; column < headers.length; column++) {
      const rawCell = column < values.length ? values[column] : undefined;
      cells.push(makeTableCell(types[column], tableText(rawCell), rawCell, rowIndex));
    }
    rows.push({ cells: cells });
  }
  const node = newNode('table');
  node.title = clip(readText(raw.title), 240);
  node.headers = headers;
  node.rows = rows;
  node.total = readFlag(raw.total);
  node.wrap = readFlag(raw.wrap);
  node.totalRow = node.total ? tableTotalRow(headers, types, rows) : [];
  return node;
}

function parseTabs(raw: RawNode, depth: number, counter: Counter): GenUiNode {
  const tabsValue = asArray(raw.tabs);
  if (!tabsValue.length) return unsupportedNode(raw, 'tabs 没有标签页');
  if (tabsValue.length > GENUI_MAX_TABS) return unsupportedNode(raw, 'tabs size limit');
  const node = newNode('tabs');
  node.title = clip(readText(raw.title), 240);
  for (let index = 0; index < tabsValue.length; index++) {
    if (counter.overflow) break;
    counter.count += 1;
    if (counter.count > GENUI_MAX_NODES) {
      counter.overflow = true;
      break;
    }
    const value = tabsValue[index];
    const tab = newNode('tab');
    if (isRecord(value)) {
      const entry = value as RawTab;
      tab.label = clip(readText(entry.label), 120);
      const content = present(entry.items) ? entry.items : entry.content;
      tab.items = parseItems(content, depth, counter);
    }
    node.items.push(tab);
  }
  if (counter.overflow) return unsupportedNode(raw, '组件数量或层级超出上限');
  if (!node.items.length) return unsupportedNode(raw, 'tabs 没有标签页');
  return node;
}

function parseChart(raw: RawNode): GenUiNode {
  const kind = readText(raw.kind).trim().toLowerCase() || 'bars';
  if (kind !== 'bars' && kind !== 'line' && kind !== 'donut') {
    return unsupportedNode(raw, 'chart options');
  }
  if (readFlag(raw.stacked) && kind !== 'bars') return unsupportedNode(raw, 'chart options');
  const seriesValues = asArray(raw.series);
  const count = seriesValues.length ? seriesValues.length : 1;
  if (count > GENUI_MAX_CHART_SERIES) return unsupportedNode(raw, 'chart series');
  if (kind === 'donut' && count !== 1) return unsupportedNode(raw, 'chart series');
  const paletteValues = asArray(raw.palette);
  const paletteColors: string[] = [];
  for (const value of paletteValues) paletteColors.push(safeColor(value));
  const series: GenUiChartSeries[] = [];
  let referenceLabels: string[] = [];
  for (let index = 0; index < count; index++) {
    let item: RawChartSeries = {};
    let dataValue: Object | undefined = raw.data;
    if (seriesValues.length) {
      if (!isRecord(seriesValues[index])) return unsupportedNode(raw, 'chart series');
      item = seriesValues[index] as RawChartSeries;
      dataValue = item.data;
    }
    const pointsValue = asArray(dataValue);
    if (!pointsValue.length || pointsValue.length > GENUI_MAX_CHART_POINTS) {
      return unsupportedNode(raw, 'chart data');
    }
    const points: GenUiChartPoint[] = [];
    const labels: string[] = [];
    for (let pointIndex = 0; pointIndex < pointsValue.length; pointIndex++) {
      if (!isRecord(pointsValue[pointIndex])) return unsupportedNode(raw, 'chart data');
      const point = pointsValue[pointIndex] as RawChartPoint;
      if (typeof point.value !== 'number' || !Number.isFinite(point.value) ||
        Math.abs(point.value) > 1e12) {
        return unsupportedNode(raw, 'chart data');
      }
      const label = clip(readText(point.label), 80);
      const color = safeColor(point.color) || paletteColors[pointIndex] || '';
      points.push({ label: label, value: point.value as number, color: color });
      labels.push(label);
    }
    if (index === 0) {
      referenceLabels = labels;
    } else if (labels.length !== referenceLabels.length) {
      return unsupportedNode(raw, 'unaligned series');
    } else {
      for (let pointIndex = 0; pointIndex < labels.length; pointIndex++) {
        if (labels[pointIndex] !== referenceLabels[pointIndex]) {
          return unsupportedNode(raw, 'unaligned series');
        }
      }
    }
    const label = seriesValues.length
      ? clip(readText(item.label), 120)
      : clip(readText(raw.title), 120);
    const color = (seriesValues.length ? safeColor(item.color) : '') || paletteColors[index] || '';
    series.push({ label: label, color: color, points: points });
  }
  if (kind === 'donut') {
    let total = 0;
    for (const point of series[0].points) {
      if (point.value < 0) {
        return unsupportedNode(raw, 'donut requires non-negative values and positive total');
      }
      total += point.value;
    }
    if (!(total > 0) || !Number.isFinite(total)) {
      return unsupportedNode(raw, 'donut requires non-negative values and positive total');
    }
  }
  const node = newNode('chart');
  node.title = clip(readText(raw.title), 240);
  node.chartKind = kind;
  node.horizontal = kind === 'bars' && readFlag(raw.horizontal);
  node.stacked = kind === 'bars' && readFlag(raw.stacked);
  node.series = series;
  return node;
}

/* ------------------------------------------------------------------------- */
/* 内嵌位图：严格 data URI、base64、魔数、尺寸与像素预算                     */
/* ------------------------------------------------------------------------- */

function base64Value(code: number): number {
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 71;
  if (code >= 48 && code <= 57) return code + 4;
  if (code === 43) return 62;
  if (code === 47) return 63;
  return -1;
}

/** 严格 base64 解码：拒绝空白、非法字符、非规范补位与不可达补位。 */
function decodeBase64(text: string): Uint8Array | undefined {
  if (!text.length || text.length % 4 !== 0) return undefined;
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const size = text.length / 4 * 3 - padding;
  if (size <= 0) return undefined;
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (let index = 0; index < text.length; index += 4) {
    const c0 = text.charCodeAt(index);
    const c1 = text.charCodeAt(index + 1);
    const c2 = text.charCodeAt(index + 2);
    const c3 = text.charCodeAt(index + 3);
    const last = index + 4 === text.length;
    if (!last && (c2 === 61 || c3 === 61)) return undefined;
    const a = base64Value(c0);
    const b = base64Value(c1);
    const c = c2 === 61 ? 0 : base64Value(c2);
    const d = c3 === 61 ? 0 : base64Value(c3);
    if (a < 0 || b < 0 || c < 0 || d < 0) return undefined;
    if (c2 === 61) {
      if (c3 !== 61 || (b & 0x0f) !== 0) return undefined;
    } else if (c3 === 61 && (c & 0x03) !== 0) {
      return undefined;
    }
    bytes[offset++] = (a << 2) | (b >> 4);
    if (offset < size) bytes[offset++] = ((b & 0x0f) << 4) | (c >> 2);
    if (offset < size) bytes[offset++] = ((c & 0x03) << 6) | d;
  }
  return offset === size ? bytes : undefined;
}

function readU16BE(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > bytes.length) return -1;
  return bytes[offset] * 256 + bytes[offset + 1];
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > bytes.length) return -1;
  return bytes[offset + 1] * 256 + bytes[offset];
}

function readU24LE(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 3 > bytes.length) return -1;
  return bytes[offset] + bytes[offset + 1] * 256 + bytes[offset + 2] * 65536;
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > bytes.length) return -1;
  return bytes[offset] * 16777216 + bytes[offset + 1] * 65536 + bytes[offset + 2] * 256 + bytes[offset + 3];
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > bytes.length) return -1;
  return bytes[offset + 3] * 16777216 + bytes[offset + 2] * 65536 + bytes[offset + 1] * 256 + bytes[offset];
}

function imageMime(bytes: Uint8Array): string {
  if (bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71 &&
    bytes[4] === 13 && bytes[5] === 10 && bytes[6] === 26 && bytes[7] === 10) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 6 && bytes[0] === 71 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 56 &&
    (bytes[4] === 55 || bytes[4] === 57) && bytes[5] === 97) return 'image/gif';
  if (bytes.length >= 12 && bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70 &&
    bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80) return 'image/webp';
  return '';
}

function pngDimensions(bytes: Uint8Array): number[] {
  if (bytes.length < 45 || bytes[12] !== 73 || bytes[13] !== 72 || bytes[14] !== 68 || bytes[15] !== 82) {
    return [];
  }
  if (readU32BE(bytes, 8) !== 13) return [];
  const end = bytes.length - 12;
  if (readU32BE(bytes, end) !== 0 || bytes[end + 4] !== 73 || bytes[end + 5] !== 69 ||
    bytes[end + 6] !== 78 || bytes[end + 7] !== 68) {
    return [];
  }
  const width = readU32BE(bytes, 16);
  const height = readU32BE(bytes, 20);
  return width > 0 && height > 0 ? [width, height] : [];
}

function jpegDimensions(bytes: Uint8Array): number[] {
  if (bytes.length < 4 || bytes[bytes.length - 2] !== 255 || bytes[bytes.length - 1] !== 217) {
    return [];
  }
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 255) {
      offset += 1;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 255) offset += 1;
    if (offset >= bytes.length) break;
    const marker = bytes[offset];
    offset += 1;
    if (marker === 216 || marker === 217 || marker === 1 || (marker >= 208 && marker <= 215)) continue;
    if (offset + 2 > bytes.length) break;
    const length = readU16BE(bytes, offset);
    if (length < 2 || offset + length > bytes.length) break;
    if (marker >= 192 && marker <= 207 && marker !== 196 && marker !== 200 && marker !== 204) {
      if (length < 7) break;
      const height = readU16BE(bytes, offset + 3);
      const width = readU16BE(bytes, offset + 5);
      return width > 0 && height > 0 ? [width, height] : [];
    }
    offset += length;
  }
  return [];
}

function gifDimensions(bytes: Uint8Array): number[] {
  if (bytes.length < 11 || bytes[3] !== 56 || (bytes[4] !== 55 && bytes[4] !== 57) || bytes[5] !== 97) {
    return [];
  }
  if (bytes[bytes.length - 1] !== 59) return [];
  const width = readU16LE(bytes, 6);
  const height = readU16LE(bytes, 8);
  return width > 0 && height > 0 ? [width, height] : [];
}

function webpDimensions(bytes: Uint8Array): number[] {
  if (bytes.length < 30) return [];
  const riffSize = readU32LE(bytes, 4);
  if (riffSize < 4 || riffSize + 8 > bytes.length) return [];
  const chunkSize = readU32LE(bytes, 16);
  if (chunkSize <= 0 || 20 + chunkSize > bytes.length) return [];
  const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (chunk === 'VP8X') {
    const width = readU24LE(bytes, 24);
    const height = readU24LE(bytes, 27);
    return width >= 0 && height >= 0 ? [width + 1, height + 1] : [];
  }
  if (chunk === 'VP8 ') {
    if (bytes[23] !== 157 || bytes[24] !== 1 || bytes[25] !== 42) return [];
    const width = readU16LE(bytes, 26);
    const height = readU16LE(bytes, 28);
    return width > 0 && height > 0 ? [width & 0x3fff, height & 0x3fff] : [];
  }
  if (chunk === 'VP8L') {
    if (bytes[20] !== 47) return [];
    const bits = readU32LE(bytes, 21);
    if (bits < 0) return [];
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return [width, height];
  }
  return [];
}

function imageDimensions(bytes: Uint8Array, mime: string): number[] {
  if (mime === 'image/png') return pngDimensions(bytes);
  if (mime === 'image/jpeg') return jpegDimensions(bytes);
  if (mime === 'image/gif') return gifDimensions(bytes);
  if (mime === 'image/webp') return webpDimensions(bytes);
  return [];
}

function imageFingerprint(bytes: Uint8Array): string {
  let hash = 0;
  for (let index = 0; index < bytes.length; index++) {
    hash = (hash * 31 + bytes[index]) | 0;
  }
  return String(hash) + ':' + String(bytes.length);
}

function inlineImage(src: string): InlineImageResult {
  const fail = (reason: string): InlineImageResult => ({ ok: false, reason: reason, image: emptyImage() });
  if (!src || !src.startsWith('data:')) return fail('image src');
  const comma = src.indexOf(',');
  if (comma < 0) return fail('image data');
  const meta = src.slice(5, comma);
  if (!/^image\/(?:png|jpeg|gif|webp);base64$/.test(meta)) return fail('image src');
  const declared = meta.slice(0, meta.length - 7);
  const payload = src.slice(comma + 1);
  const maxEncoded = Math.ceil(GENUI_MAX_IMAGE_BYTES / 3) * 4;
  if (!payload.length) return fail('image data');
  if (payload.length > maxEncoded) return fail('image size');
  const bytes = decodeBase64(payload);
  if (!bytes || bytes.length > GENUI_MAX_IMAGE_BYTES) return fail('image data');
  const detected = imageMime(bytes);
  if (!detected || detected !== declared) return fail('image data');
  const dimensions = imageDimensions(bytes, detected);
  if (dimensions.length !== 2) return fail('image dimensions');
  const width = dimensions[0];
  const height = dimensions[1];
  if (width <= 0 || height <= 0 || width > GENUI_MAX_IMAGE_SIDE || height > GENUI_MAX_IMAGE_SIDE ||
    width * height > GENUI_MAX_IMAGE_PIXELS) return fail('image dimensions');
  return {
    ok: true, reason: '',
    image: {
      mediaType: detected, data: payload, width: width, height: height, bytes: bytes.length,
      fingerprint: imageFingerprint(bytes)
    }
  };
}

function parseImage(raw: RawNode): GenUiNode {
  const result = inlineImage(readText(raw.src).trim());
  if (!result.ok) return unsupportedNode(raw, result.reason);
  const node = newNode('image');
  node.image = result.image;
  node.label = clip(readText(raw.alt), 240);
  node.subtitle = clip(readText(raw.caption), 400);
  return node;
}

function parseItems(value: Object | undefined, depth: number, counter: Counter): GenUiNode[] {
  return parseList(asArray(value), depth + 1, counter);
}

function parseAny(value: Object, depth: number, counter: Counter): GenUiNode {
  if (isRecord(value)) return parseNode(value as RawNode, depth, counter);
  counter.count += 1;
  if (typeof value === 'string' || typeof value === 'number') {
    const node = newNode('text');
    node.text = clip(readText(value), GENUI_MAX_TEXT);
    return node;
  }
  return unsupportedNode(value, 'spec');
}

function parseList(items: Object[], depth: number, counter: Counter): GenUiNode[] {
  const nodes: GenUiNode[] = [];
  for (const item of items) {
    if (counter.overflow) break;
    if (counter.count >= GENUI_MAX_NODES) {
      counter.overflow = true;
      break;
    }
    nodes.push(parseAny(item, depth, counter));
  }
  return nodes;
}

function parseListItems(value: Object | undefined, depth: number, counter: Counter): GenUiNode[] {
  const nodes: GenUiNode[] = [];
  const items = asArray(value);
  const limit = Math.min(items.length, GENUI_MAX_LIST);
  for (let index = 0; index < limit; index++) {
    const item = items[index];
    if (isRecord(item)) {
      const entry = item as RawNode;
      if (readText(entry.type)) {
        nodes.push(parseNode(entry, depth + 1, counter));
        continue;
      }
      const node = newNode('item');
      node.label = clip(readText(entry.title), 240);
      node.text = clip(readText(entry.desc), GENUI_MAX_TEXT);
      node.subtitle = clip(readText(entry.time), 120);
      if (!node.label && !node.text) node.text = sourceText(item);
      nodes.push(node);
    } else if (typeof item === 'string' || typeof item === 'number') {
      const node = newNode('item');
      node.text = clip(readText(item), GENUI_MAX_TEXT);
      nodes.push(node);
    }
  }
  return nodes;
}

function parsePairs(value: Object | undefined): GenUiPair[] {
  const pairs: GenUiPair[] = [];
  const items = asArray(value);
  const limit = Math.min(items.length, GENUI_MAX_PAIRS);
  for (let index = 0; index < limit; index++) {
    const item = items[index];
    if (!isRecord(item)) continue;
    const raw = item as RawPair;
    pairs.push({ key: clip(readText(raw.key), 200), value: clip(readText(raw.value), 1000) });
  }
  return pairs;
}

function parseNode(raw: RawNode, depth: number, counter: Counter): GenUiNode {
  counter.count += 1;
  if (counter.count > GENUI_MAX_NODES || depth > GENUI_MAX_DEPTH) {
    counter.overflow = true;
    return unsupportedNode(raw, '组件数量或层级超出上限');
  }
  const type = readText(raw.type).trim().toLowerCase();
  // 条件显示和数据转换依赖主机表单状态，只读预览无法正确呈现，保留原文。
  if (raw.when !== undefined) return unsupportedNode(raw, '条件显示 / conditional visibility');
  if (raw.filter || raw.sortField) {
    return unsupportedNode(raw, (type || 'spec') + ' 数据转换');
  }
  if (type === 'text') {
    const node = newNode('text');
    node.text = clip(readText(present(raw.content) ? raw.content : raw.text), GENUI_MAX_TEXT);
    const size = readText(raw.size).toLowerCase();
    node.level = size === 'h1' ? 1 : size === 'h2' ? 2 : size === 'h3' ? 3 : 0;
    return node;
  }
  if (type === 'card') {
    const node = newNode('card');
    node.title = clip(readText(present(raw.title) ? raw.title : raw.label), 240);
    const content = present(raw.items) ? raw.items : (present(raw.content) ? raw.content : raw.body);
    node.items = parseItems(content, depth, counter);
    if (!node.items.length && !node.title) return unsupportedNode(raw, 'card 没有内容');
    return node;
  }
  if (type === 'row' || type === 'col' || type === 'grid') {
    const node = newNode(type);
    node.title = clip(readText(raw.title), 240);
    const columns = present(raw.cols) ? raw.cols : raw.columns;
    node.columns = clampColumns(readNumber(columns, 2));
    node.items = parseItems(raw.items, depth, counter);
    if (!node.items.length) return unsupportedNode(raw, type + ' 没有内容');
    return node;
  }
  if (type === 'list' || type === 'timeline' || type === 'steps') {
    const node = newNode('list');
    node.title = clip(readText(raw.title), 240);
    node.items = parseListItems(present(raw.items) ? raw.items : raw.steps, depth, counter);
    if (!node.items.length) return unsupportedNode(raw, type + ' 没有条目');
    return node;
  }
  if (type === 'keyvalue') {
    const node = newNode('keyvalue');
    node.title = clip(readText(raw.title), 240);
    node.pairs = parsePairs(raw.pairs);
    if (!node.pairs.length) return unsupportedNode(raw, 'keyvalue 没有内容');
    return node;
  }
  if (type === 'stat' || type === 'hero') {
    const node = newNode('stat');
    node.label = clip(readText(raw.label), 240);
    node.value = clip(readText(raw.value), 240);
    node.delta = clip(readText(raw.delta), 120);
    node.title = clip(readText(raw.title), 240);
    node.subtitle = clip(readText(raw.subtitle), 400);
    if (!node.label && !node.value && !node.title) return unsupportedNode(raw, type + ' 没有内容');
    return node;
  }
  if (type === 'badge') {
    const node = newNode('badge');
    node.label = clip(readText(raw.label), 240);
    if (!node.label) return unsupportedNode(raw, 'badge 没有内容');
    return node;
  }
  if (type === 'callout') {
    const node = newNode('callout');
    node.title = clip(readText(raw.title), 240);
    node.text = clip(readText(present(raw.content) ? raw.content : raw.text), GENUI_MAX_TEXT);
    if (!node.title && !node.text) return unsupportedNode(raw, 'callout 没有内容');
    return node;
  }
  if (type === 'progress') {
    const value = readNumber(raw.value, NaN);
    if (!Number.isFinite(value)) return unsupportedNode(raw, 'progress value');
    const node = newNode('progress');
    node.label = clip(readText(raw.label), 240);
    node.percent = Math.max(0, Math.min(100, value));
    node.hasPercent = true;
    const target = readNumber(raw.target, NaN);
    node.hasTarget = Number.isFinite(target);
    node.target = node.hasTarget ? Math.max(0, Math.min(100, target)) : 0;
    node.variant = readText(raw.variant).toLowerCase() === 'ring' ? 'ring' : 'linear';
    return node;
  }
  if (type === 'table') {
    const table = parseTable(raw);
    counter.cells += table.headers.length * table.rows.length;
    for (const row of table.rows) {
      for (const cell of row.cells) counter.points += cell.spark.length;
    }
    if (counter.cells > GENUI_MAX_TABLE_CELLS || counter.points > 2400) counter.overflow = true;
    return table;
  }
  if (type === 'tabs') return parseTabs(raw, depth, counter);
  if (type === 'chart') {
    const chart = parseChart(raw);
    for (const series of chart.series) counter.points += series.points.length;
    if (counter.points > 2400) counter.overflow = true;
    return chart;
  }
  if (type === 'image') {
    const picture = parseImage(raw);
    counter.pixels += picture.image.width * picture.image.height;
    if (counter.pixels > 4 * GENUI_MAX_IMAGE_PIXELS) counter.overflow = true;
    return picture;
  }
  if (type === 'divider') return newNode('divider');
  if (type === 'spacer') return newNode('spacer');
  if (type === 'code' || type === 'json') {
    const node = newNode('code');
    const content = type === 'code' ? raw.code : (present(raw.value) ? raw.value : raw.code);
    node.text = clip(typeof content === 'string' ? content : jsonText(content), GENUI_MAX_TEXT);
    return node;
  }
  // button/compare/diff/file-tree/accordion 等未覆盖：保留原文，不执行任何动作。
  return unsupportedNode(raw, type ? type : '未知组件');
}

export function parseGenUi(source: string): GenUiDocument {
  const text = typeof source === 'string' ? source : '';
  if (!text.trim()) return failedDocument(text, '没有规格内容');
  if (text.length > GENUI_LIMIT) return failedDocument(text, '规格超出预览上限');
  let parsed: Object;
  try {
    parsed = JSON.parse(text) as Object;
  } catch {
    return failedDocument(text, 'JSON 解析失败');
  }
  const counter: Counter = { count: 0, overflow: false, cells: 0, points: 0, pixels: 0 };
  let nodes: GenUiNode[] = [];
  let title = '';
  if (Array.isArray(parsed)) {
    nodes = parseList(parsed as Object[], 0, counter);
  } else if (isRecord(parsed)) {
    const spec = parsed as RawNode;
    // 规格级标题只在没有 when 时显示（与 Web 端一致）。
    if (spec.when === undefined) title = clip(readText(spec.title), 240);
    nodes = readText(spec.type) ? [parseNode(spec, 0, counter)]
      : parseList(asArray(spec.items), 0, counter);
  } else {
    return failedDocument(text, '规格不是对象');
  }
  if (counter.overflow) return failedDocument(text, '组件数量或层级超出上限');
  if (!nodes.length) return failedDocument(text, '没有可预览的组件');
  return { ok: true, reason: '', title: title, nodes: nodes, source: text };
}
