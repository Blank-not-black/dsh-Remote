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
 * 组件范围与 public/genui.js 的只读子集对齐，但首版只覆盖文本、卡片、列表和
 * 简单状态（stat/progress/badge/callout）；图表、表格、图片、标签页等按
 * 「暂不支持」保留原文，见 docs/genui-harmonyos.md。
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

export interface GenUiPair {
  key: string;
  value: string;
}

export interface GenUiNode {
  /** text / card / row / col / grid / list / item / keyvalue / stat / badge / progress / callout / code / divider / spacer / unsupported */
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

export const GENUI_EMPTY_NODE: GenUiNode = {
  kind: 'spacer', title: '', text: '', label: '', value: '', delta: '', subtitle: '',
  level: 0, columns: 2, percent: 0, target: 0, hasPercent: false, hasTarget: false,
  variant: '', reason: '', items: [], pairs: []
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
  when?: Object;
  filter?: Object;
  sortField?: Object;
  name?: Object;
  desc?: Object;
  time?: Object;
  code?: Object;
}

interface Counter {
  count: number;
  overflow: boolean;
}

function newNode(kind: string): GenUiNode {
  return {
    kind: kind, title: '', text: '', label: '', value: '', delta: '', subtitle: '',
    level: 0, columns: 2, percent: 0, target: 0, hasPercent: false, hasTarget: false,
    variant: '', reason: '', items: [], pairs: []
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

function readNumber(value: Object | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value.trim().replace(/[,，\s%]/g, ''));
    if (Number.isFinite(parsed)) return parsed;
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
  if (type === 'divider') return newNode('divider');
  if (type === 'spacer') return newNode('spacer');
  if (type === 'code' || type === 'json') {
    const node = newNode('code');
    const content = type === 'code' ? raw.code : (present(raw.value) ? raw.value : raw.code);
    node.text = clip(typeof content === 'string' ? content : jsonText(content), GENUI_MAX_TEXT);
    return node;
  }
  // chart/table/tabs/image/button 等首版未覆盖：保留原文，不执行任何动作。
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
  const counter: Counter = { count: 0, overflow: false };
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
