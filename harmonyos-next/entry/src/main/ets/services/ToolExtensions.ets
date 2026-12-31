// Bounded Remote UI v1 renderer. Local form bindings are isolated per page.
// Host actions must be declared by both the manifest and the rendered page.
import { cleanToolText } from './HostTools';

export const TOOL_CAPS: string[] = ['layout.basic', 'layout.grid', 'layout.card', 'layout.scroll',
  'display.text', 'display.stat', 'display.badge', 'display.progress', 'data.alert', 'data.empty', 'data.list', 'data.table', 'action.call',
  'layout.list', 'layout.safearea', 'input.button', 'input.input', 'input.textarea', 'input.switch', 'input.select',
  'input.slider', 'form.input', 'state.local', 'state.patch', 'action.set', 'action.refresh', 'display.icon', 'data.chart',
  'draw.canvas', 'display.image', 'resource.image', 'theme.tokens', 'theme.dark'];
const TOOL_ID = /^[a-z0-9][a-z0-9._-]{0,63}:[a-z0-9][a-z0-9._-]{0,63}$/;
const TOOL_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const TOOL_PAGE = /^[a-zA-Z0-9_.:-]{1,128}$/;
interface ToolMethod {
  permission?: string;
  id: string;
  effect: string;
  params?: Record<string, Object>;
}
interface ToolManifest {
  source?: string;
  extensionId: string;
  name?: string;
  description?: string;
  entries: string[];
  protocols: number[];
  available?: boolean;
  required: string[];
  optional?: string[];
  methods?: ToolMethod[];
}
export interface ExtensionIndex {
  ok: boolean;
  protocol: string;
  versions: number[];
  extensions: ToolManifest[];
}
export interface ExtensionInfo {
  builtin: boolean;
  id: string;
  name: string;
  description: string;
  reason: string;
  reads: string[];
  methods: ToolMethod[];
  changes: boolean;
}
export function extensionItems(reply: ExtensionIndex): ExtensionInfo[] {
  if (reply?.ok !== true || reply.protocol !== 'dsh-remote-extensions' ||
    !Array.isArray(reply.versions) || !reply.versions.includes(1) ||
    !Array.isArray(reply.extensions) || reply.extensions.length > 256) throw new Error('RESPONSE');
  const rows: ExtensionInfo[] = [];
  const ids = new Set<string>();
  for (const item of reply.extensions) {
    if (!item || typeof item.extensionId !== 'string' || !TOOL_ID.test(item.extensionId) ||
      !Array.isArray(item.entries) || !item.entries.includes('plugins')) continue;
    if (ids.has(item.extensionId)) throw new Error('RESPONSE');
    ids.add(item.extensionId);
    const reads: string[] = [];
    const claimed = new Set<string>();
    if (Array.isArray(item.methods)) {
      if (item.methods.length > 64) throw new Error('RESPONSE');
      for (const method of item.methods.slice(0, 64)) {
        if (!method || typeof method.id !== 'string' || !TOOL_KEY.test(method.id) || claimed.has(method.id)) throw new Error('RESPONSE');
        claimed.add(method.id);
        if (method.effect === 'read' && (!method.params || Object.keys(method.params).length === 0)) reads.push(method.id);
      }
    }
    const missing = Array.isArray(item.required) ? item.required.filter(cap => !TOOL_CAPS.includes(cap)) : ['未知能力'];
    const reason = item.available !== true ? '主机当前未提供此页面' :
      !Array.isArray(item.protocols) || !item.protocols.includes(1) ? '需要其他版本的 Remote UI 协议' :
      missing.length ? '本机暂不支持 ' + missing.slice(0, 6).map(cap => cleanToolText(cap, 64)).join('、') : '';
    rows.push({ builtin: item.source === 'builtin', id: item.extensionId, name: cleanToolText(item.name, 80) || item.extensionId,
      description: cleanToolText(item.description, 500), reason: reason, reads: reads, methods: Array.isArray(item.methods) ? item.methods : [],
      changes: item.required?.includes('state.patch') === true || item.optional?.includes('state.patch') === true });
  }
  return rows;
}

interface BoundValue {
  bind: string;
}
type Field = string | number | boolean | BoundValue;
interface TableColumn {
  key?: string;
  field?: string;
  label?: Field;
}
interface ViewColumn {
  key: string;
  label: string;
  index: number;
}
interface ToolNode {
  values?: Object[] | BoundValue;
  labels?: Object[] | BoundValue;
  draw?: Object[] | BoundValue;
  color?: string;
  unit?: Field;
  accessibilityLabel?: Field;
  height?: number;
  width?: number;
  resource?: string;
  alt?: Field;
  name?: string;
  icon?: string;
  bind?: string | BoundValue;
  checked?: boolean;
  disabled?: Field;
  readonly?: boolean;
  placeholder?: Field;
  min?: number;
  max?: number;
  maxLength?: number;
  step?: number;
  options?: Object[] | BoundValue;
  onSubmit?: ActionRef;
  onChange?: ActionRef;
  onInput?: ActionRef;
  items?: Object[] | BoundValue;
  rows?: Object[] | BoundValue;
  columns?: Object[] | BoundValue;
  caption?: Field;
  empty?: Field;
  template?: ToolNode | ToolNode[];
  item?: ToolNode | ToolNode[];
  row?: ToolNode | ToolNode[];
  type: string;
  visible?: Field;
  text?: Field;
  title?: Field;
  message?: Field;
  description?: Field;
  label?: Field;
  value?: Field;
  children?: ToolNode[];
  props?: Record<string, Field>;
  onClick?: ActionRef;
}
interface ActionRef {
  action?: string;
}
interface Action {
  target?: string;
  value?: Object;
  type: string;
  method?: string;
  params?: Record<string, Object>;
}
interface ToolComponent {
  body: ToolNode;
}
interface PageMeta {
  title?: string;
  entry?: string;
}
interface PageState {
  remote?: Record<string, Object>;
  local?: Record<string, Object>;
}
interface ExtensionBody {
  schema: string;
  version: number;
  extensionId: string;
  pageId: string;
  revision: number;
  body: ToolNode;
  meta?: PageMeta;
  state?: PageState;
  components?: Record<string, ToolComponent>;
  actions?: Record<string, Action>;
}
interface ReceiptError {
  message?: string;
}
export interface ExtensionReply {
  result?: Object;
  error?: ReceiptError;
  ok: boolean;
  page?: ExtensionBody;
  extensionId?: string;
  pageId?: string;
  requestId?: string;
  status?: string;
  revision?: number;
}
export interface PlotMark {
  kind: string;
  x: number;
  y: number;
  a: number;
  b: number;
  color: string;
  width: number;
}
export interface ExtensionPlot {
  width: number;
  height: number;
  marks: PlotMark[];
  labels: string[];
}
interface RawMark {
  type: string;
  fill?: string;
  stroke?: string;
  lineWidth?: number;
  x?: Field;
  y?: Field;
  x1?: Field;
  y1?: Field;
  x2?: Field;
  y2?: Field;
  width?: Field;
  height?: Field;
  radius?: Field;
}
function plotColor(value: string): boolean {
  return typeof value === 'string' && (/^#[0-9a-fA-F]{6}$/.test(value) ||
    /^\$(primary|accent|background|surface|surfaceAlt|surfaceVariant|text|secondaryText|muted|divider|success|warning|error|danger|onPrimary|info)$/.test(value));
}

function chart(values: Object[], labels: Object[] | undefined, color: string, unit: string, bars: boolean): ExtensionPlot {
  if (!plotColor(color) || (labels && (labels.length !== values.length ||
    labels.some(label => typeof label !== 'string'))) ||
    values.some(value => typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e9)) throw new Error('PLOT');
  const points = values as number[];
  const bottom = Math.min(...points);
  const top = Math.max(...points);
  const lo = bars || top === bottom ? Math.min(0, bottom) : bottom;
  const hi = bars || top === bottom ? Math.max(0, top) : top;
  const y = (v: number): number => 101 - (v - lo) / (hi - lo || 1) * 94;
  const base = y(Math.min(hi, Math.max(0, lo)));
  const step = 296 / points.length;
  const marks: PlotMark[] = [{ kind: 'line', x: 4, y: base, a: 316, b: base, color: '$divider', width: 1 }];
  const captions: string[] = [];
  let lastX = 0;
  let lastY = 0;
  for (let i = 0; i < points.length; i++) {
    const x = bars || points.length === 1 ? 12 + step * (i + 0.5) : 12 + 296 * i / (points.length - 1);
    const v = y(points[i]);
    if (bars) {
      marks.push({ kind: 'rect', x: x - step * 0.33, y: Math.min(base, v), a: step * 0.66, b: Math.abs(base - v),
        color: color, width: 0 });
    } else if (i) {
      marks.push({ kind: 'line', x: lastX, y: lastY, a: x, b: v, color: color, width: 2.5 });
    }
    if (!bars && i === points.length - 1) marks.push({ kind: 'circle', x: x, y: v, a: 4, b: 0, color: color, width: 0 });
    lastX = x;
    lastY = v;
    captions.push((labels ? cleanToolText(labels[i] as string, 40) : '#' + (i + 1)) + ' · ' + points[i] + unit);
  }
  return { width: 320, height: 108, marks: marks, labels: captions };
}
function toolIcon(name?: string): string {
  const icons: Record<string, string> = { 'check': '✓', 'close': '✕', 'alert': '!', 'warning': '!', 'info': 'i', 'refresh': '↻',
    'settings': '⚙', 'home': '⌂', 'search': '⌕', 'user': '●', 'lock': '▣', 'clock': '◷', 'cpu': '▦', 'memory': '▤', 'chart': '▥',
    'file': '▤', 'play': '▶', 'stop': '■', 'pause': '⏸', 'plus': '+', 'minus': '−', 'arrowRight': '→', 'arrowLeft': '←', 'dot': '•',
    'success': '✓', 'error': '✕', 'question': '?', 'puzzle': '◆', 'monitor': '▣', 'list': '≡', 'star': '★', 'bolt': 'ϟ' };
  return name && Object.keys(icons).includes(name) ? icons[name] : '';
}

export interface ExtensionChoice {
  value: string | number;
  label: string;
}
export interface ExtensionField {
  kind: string;
  path: string;
  value: string | number | boolean;
  disabled: boolean;
  placeholder: string;
  maxLength: number;
  options: ExtensionChoice[];
  min: number;
  max: number;
  step: number;
}
export interface ExtensionCommand {
  kind: string;
  method: string;
  target: string;
  params: Record<string, Object>;
  value?: Object;
}
export interface ExtensionStatus {
  ok: boolean;
  found: boolean;
  receipt?: ExtensionReply;
}
export interface ExtensionEvents {
  ok: boolean;
  extensionId: string;
  pageId: string;
  revision: number;
  gap?: boolean;
}
export interface ExtensionLine {
  name: string;
  value: string;
  read?: string;
  control?: ExtensionField;
  command?: ExtensionCommand;
  disabled?: boolean;
  ordinal?: number;
  plot?: ExtensionPlot;
  resource?: string;
}
export interface RenderedExtension {
  id: string;
  pageId: string;
  revision: number;
  title: string;
  lines: ExtensionLine[];
  skipped: number;
  source: ExtensionBody;
  edits: Record<string, Object>;
}
function localPath(path: string): boolean {
  if (typeof path !== 'string' || path.length > 160) return false;
  const parts = path.split('.');
  return parts[0] === 'local' && parts.length >= 2 && parts.length <= 8 && parts.every(key => safePart(key));
}

function putLocal(local: Record<string, Object>, path: string, value: Object): void {
  if (!localPath(path)) throw new Error('INVALID_FIELD');
  const parts = path.split('.');
  let row = local;
  for (let i = 1; i < parts.length - 1; i++) {
    const key = parts[i];
    if (!Object.keys(row).includes(key)) {
      const branch: Record<string, Object> = {};
      row[key] = branch;
    }
    if (!row[key] || typeof row[key] !== 'object' || Array.isArray(row[key])) throw new Error('INVALID_FIELD');
    row = row[key] as Record<string, Object>;
  }
  row[parts[parts.length - 1]] = value;
}

// Store only page-local edits. Refreshes may change remote values but cannot
// import form contents from a different instance or an earlier connection.
export function editExtension(view: RenderedExtension, info: ExtensionInfo, path: string, value: Object): RenderedExtension {
  if (value === undefined || !localPath(path)) throw new Error('INVALID_FIELD');
  const edits: Record<string, Object> = {};
  for (const key of Object.keys(view.edits)) {
    if (key !== path && !key.startsWith(path + '.')) edits[key] = view.edits[key];
  }
  edits[path] = value;
  if (Object.keys(edits).length > 128 || JSON.stringify(edits).length > 65536) throw new Error('INVALID_FIELD');
  return extensionView({ ok: true, page: view.source }, info, view.pageId, view.revision, edits);
}

export function actionReceipt(reply: ExtensionReply, view: RenderedExtension, id: string): string {
  if (reply?.ok !== true || !id || reply.requestId !== id || reply.extensionId !== view.id || reply.pageId !== view.pageId ||
    typeof reply.revision !== 'number' || !Number.isSafeInteger(reply.revision) || reply.revision < view.revision ||
    !reply.status || !['completed', 'rejected', 'failed', 'processing'].includes(reply.status)) throw new Error('RESPONSE');
  return reply.status;
}

export function receiptSummary(reply: ExtensionReply): string {
  const value = reply.status === 'completed' ? reply.result : reply.error?.message;
  if (value === undefined || value === null) return '';
  return cleanToolText(typeof value === 'object' ? JSON.stringify(value) : String(value), 640);
}

interface MethodShape {
  type?: string;
  properties?: Record<string, Object>;
  required?: string[];
}
function methodAccepts(method: ToolMethod, params: Record<string, Object>): boolean {
  const raw = method.params ?? {};
  const shape = raw as MethodShape;
  const schema = shape.properties && (shape.type === 'object' || Array.isArray(shape.required)) ? shape.properties : raw;
  return Object.keys(params).every(key => safePart(key) && Object.keys(schema).includes(key));
}
interface FieldOption {
  label?: Field;
  value?: string | number;
}
function safePart(key: string): boolean {
  return /^[a-zA-Z_0-9$-]{1,64}$/.test(key) && !['constructor', 'prototype', '__proto__'].includes(key);
}
function scalar(data?: Object): string {
  if (typeof data === 'string') return cleanToolText(data, 4000);
  if (typeof data === 'number' && Number.isFinite(data)) return String(data);
  if (typeof data === 'boolean') return data ? 'true' : 'false';
  return '';
}
class ExtensionReader {
  private page: ExtensionBody;
  private info: ExtensionInfo;
  private count: number = 0;
  private total: number = 0;
  private bindings: number = 0;
  private item?: Object;
  private graphics: number = 0;
  private marks: number = 0;
  private images: number = 0;
  private bytes: number = 0;
  private actions: number = 0;
  private local: Record<string, Object>;
  lines: ExtensionLine[] = [];
  skipped: number = 0;

  constructor(page: ExtensionBody, info: ExtensionInfo, edits: Record<string, Object>) {
    this.local = JSON.parse(JSON.stringify(page.state?.local ?? {})) as Record<string, Object>;
    if (!this.local || typeof this.local !== 'object' || Array.isArray(this.local)) throw new Error('RESPONSE');
    for (const key of Object.keys(edits)) putLocal(this.local, key, edits[key]);
    this.page = page;
    this.info = info;
  }

  private resolve(path: string, props?: Record<string, string>): Object | undefined {
    if (++this.bindings > 2000 || typeof path !== 'string' || path.length > 256) throw new Error('RESPONSE');
    const parts = path.trim().split('.');
    if (parts.length > 8 || !parts.every(key => safePart(key))) return undefined;
    const root = ['local', 'remote', 'item', 'props', 'device'].includes(parts[0]) ? parts.shift() : 'remote';
    let value: Object | undefined = root === 'remote' ? this.page.state?.remote :
      root === 'local' ? this.local : root === 'props' ? props : root === 'item' ? this.item : undefined;
    for (const key of parts) {
      if (!safePart(key) || !value || typeof value !== 'object' || !Object.keys(value).includes(key)) return undefined;
      value = (value as Record<string, Object>)[key];
    }
    return value;
  }

  private lookup(path: string, props?: Record<string, string>): string {
    return scalar(this.resolve(path, props));
  }

  private collection(value?: Object[] | BoundValue, props?: Record<string, string>): Object[] | undefined {
    const raw = Array.isArray(value) ? value : value ? this.resolve((value as BoundValue).bind, props) : undefined;
    return Array.isArray(raw) ? raw as Object[] : undefined;
  }

  private field(field?: Field, props?: Record<string, string>): string {
    if (typeof field === 'string') {
      let rest = field.slice(0, 4000);
      let value = '';
      while (rest.includes('{{')) {
        const start = rest.indexOf('{{');
        const end = rest.indexOf('}}', start + 2);
        if (end < 0) break;
        value += rest.slice(0, start) + this.lookup(rest.slice(start + 2, end).trim(), props);
        rest = rest.slice(end + 2);
        if (value.length >= 4000) break;
      }
      return cleanToolText(value + rest, 4000);
    }
    if (field && typeof field === 'object') return this.lookup(field.bind, props);
    return scalar(field);
  }

  private add(name: string, value: string, read?: string): void {
    if (!name && !value) return;
    this.total += name.length + value.length;
    if (this.lines.length >= 600 || this.total > 120000) throw new Error('RESPONSE');
    this.lines.push({ name: name, value: value, read: read });
  }

  private list(node: ToolNode, depth: number, props?: Record<string, string>): void {
    const items = this.collection(node.items, props);
    if (!items) {
      if (node.items === undefined && Array.isArray(node.children)) {
        for (const child of node.children) this.visit(child, depth + 1, props);
      } else this.skipped++;
      return;
    }
    if (!items.length) this.add('', this.field(node.empty, props) || '暂无数据');
    if (items.length > 200) this.skipped++;
    const parent = this.item;
    const template = node.template ?? node.item ?? node.row;
    for (const entry of items.slice(0, 200)) {
      this.item = entry;
      if (template) {
        const templates: ToolNode[] = Array.isArray(template) ? template as ToolNode[] : [template as ToolNode];
        for (const child of templates) this.visit(child, depth + 1, props);
      } else if (entry && typeof entry === 'object') {
        const row = entry as Record<string, Object>;
        const keys = Object.keys(row);
        const key = ['label', 'title', 'text', 'name', 'value'].find(k => keys.includes(k) && !!scalar(row[k]));
        if (key) this.add('', scalar(row[key]));
        else this.skipped++;
      } else this.add('', scalar(entry));
    }
    this.item = parent;
  }

  private table(node: ToolNode, props?: Record<string, string>): void {
    const rows = this.collection(node.rows, props);
    if (!rows) {
      this.skipped++;
      return;
    }
    const caption = this.field(node.caption, props);
    if (!rows.length) {
      this.add(caption, this.field(node.empty, props) || '暂无数据');
      return;
    }
    const first = rows[0];
    const raw = node.columns === undefined && first && typeof first === 'object' && !Array.isArray(first) ?
      Object.keys(first).filter(key => safePart(key)) : this.collection(node.columns, props);
    const columns: ViewColumn[] = [];
    if (raw && raw.length > 30) this.skipped++;
    for (const col of (raw ?? []).slice(0, 30)) {
      const field = col as TableColumn;
      const key = typeof col === 'string' ? col : typeof col === 'number' ? '' : field?.key ?? field?.field;
      if (typeof key !== 'string' || (key && !safePart(key))) {
        this.skipped++;
        continue;
      }
      const name = typeof col === 'object' ? this.field(field.label, props) : scalar(col);
      columns.push({ key: key, label: (name || key).slice(0, 100), index: columns.length });
    }
    if (!columns.length) {
      this.skipped++;
      return;
    }
    if (rows.length > 200) this.skipped++;
    for (const row of rows.slice(0, 200)) {
      const values: string[] = [];
      const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : [];
      for (const column of columns) {
        let value = '';
        if (Array.isArray(row)) {
          const at = /^\d+$/.test(column.key) ? Number(column.key) : column.index;
          value = scalar((row as Object[])[at]);
        } else if (keys.includes(column.key)) value = scalar((row as Record<string, Object>)[column.key]);
        else if (!column.index) value = scalar(row);
        values.push(column.label + '  ' + (value.slice(0, 500) || '—'));
      }
      this.add(caption, values.join('\n'));
    }
  }

  private coordinate(raw: Field | undefined, limit: number, props?: Record<string, string>): number {
    const value = raw && typeof raw === 'object' ? this.resolve(raw.bind, props) : raw;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > limit) throw new Error('PLOT');
    return value;
  }

  private plot(node: ToolNode, props?: Record<string, string>): ExtensionPlot {
    const canvas = node.type === 'Canvas';
    const data = this.collection(canvas ? node.draw : node.values, props);
    if (!data || data.length === 0 || data.length > 64 || ++this.graphics > 8 ||
      this.marks + data.length > 256) throw new Error('PLOT');
    this.marks += data.length;
    if (!canvas) {
      const labels = this.collection(node.labels, props);
      if (node.labels && !labels) throw new Error('PLOT');
      const suffix = (typeof node.unit === 'string' && node.unit.startsWith(' ') ? ' ' : '') + this.field(node.unit, props);
      return chart(data, labels, node.color ?? '$primary', suffix.slice(0, 12), node.type === 'BarChart');
    }
    const w = node.width ?? 0;
    const h = node.height ?? 0;
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 16 || w > 640 || h < 16 || h > 320) throw new Error('PLOT');
    const marks: PlotMark[] = [];
    for (const raw of data) {
      const mark = raw as RawMark;
      const kind = mark?.type;
      const color = (kind === 'line' ? mark.stroke : mark.fill) ?? '';
      if (!plotColor(color)) throw new Error('PLOT');
      if (kind === 'line') {
        const size = this.coordinate(mark.lineWidth ?? 2, 16, props);
        if (size < 1) throw new Error('PLOT');
        marks.push({ kind: kind, color: color, x: this.coordinate(mark.x1, w, props), y: this.coordinate(mark.y1, h, props),
          a: this.coordinate(mark.x2, w, props), b: this.coordinate(mark.y2, h, props), width: size });
      } else if (kind === 'circle' || kind === 'rect') {
        marks.push({ kind: kind, color: color, x: this.coordinate(mark.x, w, props), y: this.coordinate(mark.y, h, props),
          a: kind === 'circle' ? this.coordinate(mark.radius, Math.max(w, h), props) : this.coordinate(mark.width, w, props),
          b: kind === 'circle' ? 0 : this.coordinate(mark.height, h, props), width: 0 });
      } else throw new Error('PLOT');
    }
    return { width: w, height: h, marks: marks, labels: [] };
  }

  private materialize(raw: Object, props?: Record<string, string>, depth: number = 0, bound: boolean = false): Object {
    if (++this.actions > 3200 || depth > 8 || raw === undefined) throw new Error('INVALID_FIELD');
    if (typeof raw === 'string') {
      this.bytes += raw.length;
      if (this.bytes > 120000) throw new Error('INVALID_FIELD');
    }
    if (!raw || typeof raw !== 'object') return raw;
    if (Array.isArray(raw)) return (raw as Object[]).map(value => this.materialize(value, props, depth + 1, bound));
    const record = raw as Record<string, Object>;
    const keys = Object.keys(record);
    if (!bound && keys.length === 1 && typeof record['bind'] === 'string') {
      const value = this.resolve(record['bind'] as string, props);
      if (value === undefined) throw new Error('INVALID_FIELD');
      return this.materialize(value, props, depth + 1, true);
    }
    const result: Record<string, Object> = {};
    for (const key of keys) {
      if (!safePart(key)) throw new Error('INVALID_FIELD');
      result[key] = this.materialize(record[key], props, depth + 1, bound);
    }
    return result;
  }

  private command(ref: ActionRef, props?: Record<string, string>): ExtensionCommand | undefined {
    const key = ref.action;
    const actions = this.page.actions;
    if (!actions || typeof key !== 'string' || !TOOL_KEY.test(key) || !Object.keys(actions).includes(key)) return undefined;
    const action = actions[key];
    if (action?.type === 'refresh') return { kind: 'refresh', method: '', target: '', params: {} };
    if (action?.type === 'set' && action.target && localPath(action.target) && action.value !== undefined) {
      return { kind: 'set', method: '', target: action.target, value: this.materialize(action.value, props), params: {} };
    }
    if (action?.type !== 'call' || !action.method) return undefined;
    const method = this.info.methods.find(item => item.id === action.method);
    if (!method || (method.effect !== 'write' && method.effect !== 'read')) return undefined;
    const raw = action.params ?? {};
    if (typeof raw !== 'object' || Array.isArray(raw) || !methodAccepts(method, raw)) return undefined;
    const params: Record<string, Object> = {};
    for (const name of Object.keys(raw)) params[name] = this.materialize(raw[name], props);
    if (JSON.stringify(params).length > 65536) throw new Error('INVALID_FIELD');
    return { kind: method.effect, method: method.id, target: '', params: params };
  }

  private button(label: string, ref: ActionRef, disabled: boolean, props?: Record<string, string>): void {
    let command: ExtensionCommand | undefined;
    try {
      command = this.command(ref, props);
    } catch {
      this.skipped++;
      this.lines.push({ name: label, value: '参数不完整', disabled: true });
      return;
    }
    if (!command || (!label && command.kind === 'write')) {
      this.skipped++;
      return;
    }
    const read = !disabled && command.kind === 'read' && this.info.reads.includes(command.method) ? command.method : undefined;
    this.lines.push({ name: label || command.method || ref.action || '', value: command.method, command: command,
      read: read, disabled: disabled, ordinal: this.count });
  }

  private control(node: ToolNode, props?: Record<string, string>): void {
    const binding = typeof node.bind === 'string' ? node.bind : node.bind?.bind ??
      (typeof node.value === 'object' ? node.value?.bind : undefined);
    const path = binding || (node.name && safePart(node.name) ? 'local.' + node.name : 'local.__fields.f' + this.count);
    const writable = localPath(path);
    const current = this.resolve(path, props);
    const fallback = node.checked ?? (typeof node.value === 'object' ? undefined : node.value);
    const raw = current ?? fallback;
    const min = typeof node.min === 'number' && Number.isFinite(node.min) ? Math.max(-1000000, node.min) : 0;
    const max = typeof node.max === 'number' && Number.isFinite(node.max) ? Math.min(1000000, node.max) : 100;
    const step = typeof node.step === 'number' && Number.isFinite(node.step) && node.step > 0 ? node.step : 1;
    const maxLength = typeof node.maxLength === 'number' && Number.isFinite(node.maxLength) ?
      Math.min(8000, Math.max(1, Math.floor(node.maxLength))) : 2000;
    const field: ExtensionField = { kind: node.type, path: path, disabled: !writable || node.readonly === true ||
      this.field(node.disabled, props) === 'true', value: typeof raw === 'string' ? raw.slice(0, maxLength) : scalar(raw),
      placeholder: this.field(node.placeholder, props).slice(0, 200), options: [], min: min, max: max, step: step, maxLength: maxLength };
    if (node.type === 'Switch') field.value = raw === true || raw === 1 || raw === 'true';
    if (node.type === 'Slider') {
      if (max <= min || step > max - min || (max - min) / step > 100000) {
        this.skipped++;
        return;
      }
      field.value = typeof raw === 'number' && Number.isFinite(raw) ? Math.min(max, Math.max(min, raw)) : min;
    }
    if (node.type === 'Select') {
      const options = this.collection(node.options, props) ?? [];
      if (options.length > 100) this.skipped++;
      for (const option of options.slice(0, 100)) {
        const spec = option as FieldOption;
        const value = typeof option === 'object' ? spec?.value ?? spec?.label : option;
        if (typeof value !== 'string' && typeof value !== 'number') continue;
        if (typeof value === 'string' && value.length > 2000) continue;
        const label = typeof option === 'object' ? this.field(spec?.label, props) : '';
        field.options.push({ value: value, label: (label || String(value)).slice(0, 160) });
        if (raw === value) field.value = value;
      }
      if (!field.options.length) field.disabled = true;
    }
    const name = this.field(node.label ?? node.text, props) || node.name || field.placeholder;
    this.lines.push({ name: name || '', value: '', control: field, ordinal: this.count });
    const ref = node.onSubmit ?? node.onChange ?? node.onInput;
    // No page may silently turn a keystroke or slider movement into a network request.
    if (ref && !field.disabled) this.button(name || ref.action || '', ref, false, props);
  }

  visit(node: ToolNode, depth: number = 0, props?: Record<string, string>): void {
    if (++this.count > 500 || depth > 16 || !node || typeof node.type !== 'string') throw new Error('RESPONSE');
    if (node.visible !== undefined && this.field(node.visible, props) !== 'true') return;
    const type = node.type;
    if (type === 'Table') this.table(node, props);
    else if (type === 'List') this.list(node, depth, props);
    else if (['Column', 'Row', 'Grid', 'Card', 'Scroll', 'Stack', 'Box', 'Section', 'Container', 'SafeArea'].includes(type)) {
      this.add(this.field(node.title, props), '');
      if (!Array.isArray(node.children) || node.children.length > 500) throw new Error('RESPONSE');
      for (const child of node.children) this.visit(child, depth + 1, props);
    } else if (['Text', 'Badge', 'Stat', 'Progress', 'Alert', 'Empty'].includes(type)) {
      this.add(this.field(node.label ?? node.title, props),
        this.field(node.text ?? node.value ?? node.message ?? node.description, props));
    } else if (['Input', 'TextArea', 'Slider', 'Switch', 'Select'].includes(type)) {
      this.control(node, props);
    } else if (type === 'Button' && node.onClick) {
      this.button(this.field(node.text ?? node.label, props), node.onClick, this.field(node.disabled, props) === 'true', props);
    } else if (type === 'LineChart' || type === 'BarChart' || type === 'Canvas') {
      try {
        const plot = this.plot(node, props);
        this.lines.push({ name: this.field(node.accessibilityLabel ?? node.label ?? node.title, props), value: '', plot: plot });
      } catch {
        this.skipped++;
        this.add('', this.field(node.text ?? node.label, props));
      }
    } else if (type === 'Image') {
      if (typeof node.resource === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(node.resource) &&
        !node.resource.includes('..') && ++this.images <= 12) {
        this.lines.push({ name: this.field(node.alt ?? node.label, props), value: '', resource: node.resource });
      } else this.skipped++;
    } else if (type === 'Icon' || type === 'Loading') {
      this.add(toolIcon(node.name ?? node.icon), this.field(node.label ?? node.text, props) || (type === 'Loading' ? '…' : ''));
    } else if (type === 'Divider' || type === 'Spacer') {
      return;
    } else if (/^[A-Z][A-Za-z0-9]{0,31}$/.test(type) && this.page.components && Object.keys(this.page.components).includes(type)) {
      const params: Record<string, string> = {};
      if (node.props) {
        if (Object.keys(node.props).length > 64) throw new Error('RESPONSE');
        const raw = node.props;
        for (const key of Object.keys(raw)) if (safePart(key)) params[key] = this.field(raw[key], props);
      }
      this.visit(this.page.components[type].body, depth + 1, params);
    } else this.skipped++;
  }
}
export function extensionView(reply: ExtensionReply, info: ExtensionInfo, expected: string = '',
  floor: number = 0, edits: Record<string, Object> = {}): RenderedExtension {
  const page = reply?.page;
  if (!page || !reply.ok || info.reason || page.extensionId !== info.id || !TOOL_ID.test(info.id) ||
    page.schema !== 'remote-ui' || page.version !== 1 || page.meta?.entry !== 'plugins' ||
    typeof page.pageId !== 'string' || !TOOL_PAGE.test(page.pageId) || (expected && page.pageId !== expected) ||
    !Number.isSafeInteger(page.revision) || page.revision <= 0 || page.revision < floor) throw new Error('RESPONSE');
  const reader = new ExtensionReader(page, info, edits);
  reader.visit(page.body);
  if (reader.lines.length > 600 || JSON.stringify(reader.lines).length > 512000) throw new Error('RESPONSE');
  return { id: info.id, pageId: page.pageId, revision: page.revision, title: cleanToolText(page.meta.title, 80) || info.name,
    lines: reader.lines, skipped: reader.skipped, source: page, edits: edits };
}
export function checkReadReceipt(reply: ExtensionReply, view: RenderedExtension, requestId: string): number {
  if (!reply || reply.ok !== true || reply.requestId !== requestId || reply.status !== 'completed' ||
    reply.extensionId !== view.id || reply.pageId !== view.pageId || typeof reply.revision !== 'number' ||
    !Number.isSafeInteger(reply.revision) || reply.revision < view.revision) throw new Error('RESPONSE');
  return reply.revision;
}

export interface MonitorPoint {
  pageId: string;
  revision: number;
  at: number;
  cpu: number;
  memory: number;
}
export interface MonitorTrend {
  value: number;
  average: number;
  peak: number;
  plot: ExtensionPlot;
}

// Automatic reads are limited to the host's builtin, with an enabled, parameterless sample action.
export function monitorButton(info: ExtensionInfo, page: RenderedExtension): number {
  if (!info.builtin || info.reason || info.id !== 'example.monitor:panel' || info.id !== page.id ||
    !info.reads.includes('sample') || !info.methods.some(m => m.id === 'sample' && m.effect === 'read' &&
    m.permission === 'monitor.read')) return -1;
  const action = page.source.actions?.['refresh'];
  if (action?.type !== 'call' || action.method !== 'sample' || (action.params && Object.keys(action.params).length > 0)) return -1;
  return page.lines.findIndex(line => !line.disabled && line.read === 'sample' && line.command?.kind === 'read' &&
    line.command.method === 'sample' && Object.keys(line.command.params).length === 0);
}

export function monitorHistory(previous: MonitorPoint[], info: ExtensionInfo, page: RenderedExtension,
  at: number = Date.now()): MonitorPoint[] {
  if (monitorButton(info, page) < 0) return [];
  const cpu = page.source.state?.remote?.['cpu'];
  const memory = page.source.state?.remote?.['memory'];
  if (typeof cpu !== 'number' || !Number.isFinite(cpu) || cpu < 0 || cpu > 100 ||
    typeof memory !== 'number' || !Number.isFinite(memory) || memory < 0 || memory > 100) return [];
  const rows = previous.filter(p => p.pageId === page.pageId && p.at <= at && at - p.at <= 60000);
  if (rows.length && rows[rows.length - 1].revision >= page.revision) return rows;
  rows.push({ pageId: page.pageId, revision: page.revision, at: at, cpu: cpu, memory: memory });
  return rows.slice(-120);
}

export function monitorTrend(rows: MonitorPoint[], memory: boolean): MonitorTrend {
  const marks: PlotMark[] = [];
  const ink = memory ? '$success' : '$primary';
  const now = rows.length ? rows[rows.length - 1].at : 0;
  let sum = 0;
  let peak = 0;
  let last = 0;
  let x = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const value = memory ? row.memory : row.cpu;
    const next = 364 - (now - row.at) * 0.006;
    if (i > 0 && row.at - rows[i - 1].at <= 6500) {
      marks.push({ kind: 'line', x: x, y: 104 - last, a: next, b: 104 - value, color: ink, width: 2.4 });
    }
    if (i === rows.length - 1 || rows[i + 1].at - row.at > 6500) {
      marks.push({ kind: 'circle', x: next, y: 104 - value, a: 3.6, b: 0, color: ink, width: 0 });
    }
    x = next;
    last = value;
    peak = Math.max(peak, value);
    sum += value;
  }
  return { value: last, average: Math.round(sum / Math.max(1, rows.length)), peak: peak,
    plot: { width: 368, height: 108, marks: marks, labels: [] } };
}
