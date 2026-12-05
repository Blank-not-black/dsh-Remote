/*
 * dsh-ui（GenUI JSON）与 HTML 围栏的安全只读预览。
 *
 * 纯逻辑模块：不导入 ArkUI、网络或文件 API，便于在 Node 中擦除类型后直接测试。
 * 安全边界：只做文本 token 解析和白名单映射，从不执行脚本、不加载外部资源、不提供
 * 任何可点击链接或表单；script/style/iframe 等标签、全部事件属性和 URL 属性都被丢弃。
 * 内容或结构超限时返回 undefined，调用方回退为源码展示。
 */

export const DSH_UI_SOURCE_LIMIT = 200000;

const MAX_HTML_TOKENS = 12000;
const MAX_BLOCKS = 300;
const MAX_PARTS = 1600;
const MAX_TABLE_ROWS = 60;
const MAX_TABLE_COLUMNS = 12;
const MAX_LIST_DEPTH = 4;
const MAX_JSON_NODES = 240;
const MAX_JSON_DEPTH = 12;
const MAX_JSON_ITEMS = 100;
const MAX_DIFFS = 30;

export interface DshUiSpan {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  tone?: string;
}

export interface DshUiCell {
  parts: DshUiSpan[];
  header?: boolean;
}

export interface DshUiBlock {
  kind: string;
  parts: DshUiSpan[];
  level?: number;
  marker?: string;
  rows?: DshUiCell[][];
  text?: string;
  label?: string;
  value?: number;
  valueText?: string;
  delta?: string;
  subtitle?: string;
  tone?: string;
  target?: number;
}

export interface DshUiPreview {
  source: string;
  blocks: DshUiBlock[];
}

/**
 * 识别支持的围栏语言并返回只读预览；undefined 表示按源码展示。
 * 与 Web 端一致：dsh-ui 是 GenUI JSON，html/htm 是只读 HTML。
 */
export function buildDshUiPreview(language: string, source: string): DshUiPreview | undefined {
  const lang = (language || '').toLowerCase();
  if (!source || source.length > DSH_UI_SOURCE_LIMIT) return undefined;
  try {
    if (lang === 'dsh-ui') return buildGenUi(source);
    if (lang === 'html' || lang === 'htm') return buildHtml(source);
  } catch (error) {
    return undefined;
  }
  return undefined;
}

/* ------------------------------------------------------------------------- *
 * HTML：白名单 token 解析
 * ------------------------------------------------------------------------- */

interface HtmlToken {
  kind: string; // text | start | end | raw
  name: string;
  text: string;
  selfClose?: boolean;
}

interface TagRead {
  name: string;
  next: number;
  selfClose: boolean;
}

interface HtmlStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  tone?: string;
}

const PLAIN_STYLE: HtmlStyle = {};

/* 这些元素的内容整体丢弃；tokenizer 直接跳到闭合标签，避免内容里的 < 被误解析。 */
const RAW_DROP = new Set<string>(['script', 'style', 'iframe', 'object', 'embed', 'textarea', 'title',
  'xmp', 'noembed', 'noframes', 'noscript', 'plaintext', 'svg', 'math', 'template']);

const VOID_TAGS = new Set<string>(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
  'meta', 'param', 'source', 'track', 'wbr']);

const HEADINGS = new Set<string>(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

const INLINE_TAGS = new Set<string>(['a', 'abbr', 'b', 'cite', 'code', 'del', 'em', 'i', 'ins', 'kbd',
  'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var']);

const CONTAINERS = new Set<string>(['address', 'article', 'aside', 'body', 'center', 'details', 'div', 'dl',
  'figure', 'footer', 'header', 'html', 'main', 'nav', 'p', 'section']);

function isNameStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isNameChar(code: number): boolean {
  return isNameStart(code) || (code >= 48 && code <= 57) || code === 45 || code === 58 || code === 95;
}

function pushTextToken(tokens: HtmlToken[], text: string): void {
  if (!text) return;
  const last = tokens.length ? tokens[tokens.length - 1] : undefined;
  if (last !== undefined && last.kind === 'text') {
    last.text += text;
    return;
  }
  tokens.push({ kind: 'text', name: '', text: text });
}

function checkTokenBudget(tokens: HtmlToken[]): void {
  if (tokens.length > MAX_HTML_TOKENS) throw new Error('token budget');
}

function readTag(source: string, start: number, closing: boolean): TagRead | undefined {
  let index = start;
  let name = '';
  while (index < source.length && isNameChar(source.charCodeAt(index))) {
    name += source.charAt(index);
    index++;
  }
  if (!name) return undefined;
  let selfClose = false;
  let quote = '';
  while (index < source.length) {
    const ch = source.charAt(index);
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      index++;
      break;
    } else if (ch === '/' && source.charAt(index + 1) === '>') {
      selfClose = true;
      index += 2;
      break;
    }
    index++;
  }
  return { name: name.toLowerCase(), next: index, selfClose: selfClose };
}

function findRawClose(source: string, from: number, name: string): number {
  const needle = '</' + name;
  const lower = source.toLowerCase();
  const found = lower.indexOf(needle, from);
  if (found < 0) return source.length;
  const end = source.indexOf('>', found + needle.length);
  return end < 0 ? source.length : end + 1;
}

function tokenizeHtml(source: string): HtmlToken[] {
  const tokens: HtmlToken[] = [];
  let index = 0;
  while (index < source.length) {
    const lt = source.indexOf('<', index);
    if (lt < 0) {
      pushTextToken(tokens, source.slice(index));
      break;
    }
    if (lt > index) pushTextToken(tokens, source.slice(index, lt));
    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      index = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith('<![CDATA[', lt)) {
      const end = source.indexOf(']]>', lt + 9);
      index = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith('<!', lt) || source.startsWith('<?', lt)) {
      const end = source.indexOf('>', lt + 2);
      index = end < 0 ? source.length : end + 1;
      continue;
    }
    if (source.startsWith('</', lt)) {
      const parsed = readTag(source, lt + 2, true);
      if (parsed === undefined) {
        pushTextToken(tokens, '<');
        index = lt + 1;
        continue;
      }
      tokens.push({ kind: 'end', name: parsed.name, text: '' });
      checkTokenBudget(tokens);
      index = parsed.next;
      continue;
    }
    if (isNameStart(source.charCodeAt(lt + 1))) {
      const parsed = readTag(source, lt + 1, false);
      if (parsed === undefined) {
        pushTextToken(tokens, '<');
        index = lt + 1;
        continue;
      }
      index = parsed.next;
      if (RAW_DROP.has(parsed.name)) {
        tokens.push({ kind: 'raw', name: parsed.name, text: '' });
        if (!VOID_TAGS.has(parsed.name)) index = findRawClose(source, index, parsed.name);
        checkTokenBudget(tokens);
        continue;
      }
      tokens.push({ kind: 'start', name: parsed.name, text: '', selfClose: parsed.selfClose });
      if (parsed.selfClose && !VOID_TAGS.has(parsed.name)) tokens.push({ kind: 'end', name: parsed.name, text: '' });
      checkTokenBudget(tokens);
      continue;
    }
    pushTextToken(tokens, '<');
    index = lt + 1;
  }
  return tokens;
}

function entityValue(body: string): string | undefined {
  if (body === 'amp') return '&';
  if (body === 'lt') return '<';
  if (body === 'gt') return '>';
  if (body === 'quot') return '"';
  if (body === 'apos') return "'";
  if (body === 'nbsp') return ' ';
  let code = -1;
  if (body.startsWith('#x') || body.startsWith('#X')) {
    code = parseInt(body.slice(2), 16);
  } else if (body.startsWith('#')) {
    code = parseInt(body.slice(1), 10);
  }
  if (!Number.isInteger(code) || code < 1 || code > 65535) return undefined;
  if (code >= 55296 && code <= 57343) return undefined;
  return String.fromCharCode(code);
}

function decodeEntities(text: string): string {
  if (text.indexOf('&') < 0) return text;
  let result = '';
  let index = 0;
  while (index < text.length) {
    const amp = text.indexOf('&', index);
    if (amp < 0) {
      result += text.slice(index);
      break;
    }
    if (amp > index) result += text.slice(index, amp);
    const semi = text.indexOf(';', amp + 1);
    if (semi < 0 || semi === amp + 1 || semi - amp > 12) {
      result += '&';
      index = amp + 1;
      continue;
    }
    const decoded = entityValue(text.slice(amp + 1, semi));
    if (decoded === undefined) {
      result += '&';
      index = amp + 1;
      continue;
    }
    result += decoded;
    index = semi + 1;
  }
  return result;
}

function mergeStyle(parent: HtmlStyle, name: string): HtmlStyle {
  const style: HtmlStyle = {
    bold: parent.bold, italic: parent.italic, underline: parent.underline, strike: parent.strike,
    code: parent.code, tone: parent.tone,
  };
  if (name === 'strong' || name === 'b') style.bold = true;
  if (name === 'em' || name === 'i' || name === 'cite' || name === 'var') style.italic = true;
  if (name === 'u' || name === 'ins') style.underline = true;
  if (name === 's' || name === 'del') style.strike = true;
  if (name === 'code' || name === 'kbd' || name === 'samp') style.code = true;
  if (name === 'mark') style.tone = 'warning';
  if (name === 'small') style.tone = parent.tone === undefined ? 'muted' : parent.tone;
  if (name === 'sub' || name === 'sup' || name === 'abbr' || name === 'time' || name === 'q' || name === 'span') {
    style.tone = parent.tone;
  }
  return style;
}

function sameStyle(left: DshUiSpan, right: DshUiSpan): boolean {
  return left.bold === right.bold && left.italic === right.italic && left.underline === right.underline &&
    left.strike === right.strike && left.code === right.code && left.tone === right.tone;
}

function trimPartList(parts: DshUiSpan[]): void {
  while (parts.length > 0) {
    const first = parts[0];
    const trimmed = first.text.replace(/^\s+/, '');
    if (!trimmed) {
      parts.shift();
      continue;
    }
    first.text = trimmed;
    break;
  }
  while (parts.length > 0) {
    const last = parts[parts.length - 1];
    const trimmed = last.text.replace(/\s+$/, '');
    if (!trimmed) {
      parts.pop();
      continue;
    }
    last.text = trimmed;
    break;
  }
}

class HtmlParser {
  private tokens: HtmlToken[];
  private index: number = 0;
  private blocks: DshUiBlock[] = [];
  private inline: DshUiSpan[] = [];
  private partCount: number = 0;
  private textLength: number = 0;

  constructor(tokens: HtmlToken[]) {
    this.tokens = tokens;
  }

  parse(): DshUiBlock[] {
    this.readFlow([], undefined);
    this.flush();
    return this.blocks;
  }

  private readFlow(stops: string[], target: DshUiSpan[] | undefined): void {
    const buffer = target === undefined ? this.inline : target;
    while (this.index < this.tokens.length) {
      const token = this.tokens[this.index];
      if (token.kind === 'end') {
        if (stops.indexOf(token.name) >= 0) {
          this.index++;
          return;
        }
        this.index++;
        continue;
      }
      this.index++;
      if (token.kind === 'text') {
        this.addText(token.text, PLAIN_STYLE, buffer);
        continue;
      }
      if (token.kind === 'raw') continue;
      const name = token.name;
      if (HEADINGS.has(name)) {
        this.readHeading(name, target);
      } else if (name === 'br') {
        this.addText('\n', PLAIN_STYLE, buffer);
      } else if (name === 'hr') {
        this.rule(target);
      } else if (INLINE_TAGS.has(name)) {
        this.readInline(name, PLAIN_STYLE, buffer, false);
      } else {
        this.readBlock(name, target);
      }
    }
  }

  private readBlock(name: string, target: DshUiSpan[] | undefined): void {
    if (HEADINGS.has(name)) {
      this.readHeading(name, target);
      return;
    }
    if (name === 'ul' || name === 'ol') {
      this.flush();
      this.parseList(name === 'ol', 0);
      return;
    }
    if (name === 'table') {
      this.flush();
      this.parseTable();
      return;
    }
    if (name === 'pre') {
      this.flush();
      this.parsePre();
      return;
    }
    if (name === 'blockquote') {
      if (target === undefined) {
        this.flush();
        const quote: DshUiBlock = { kind: 'quote', parts: [] };
        this.blocks.push(quote);
        this.readFlow(['blockquote'], quote.parts);
        trimPartList(quote.parts);
        if (!quote.parts.length) this.blocks.pop();
      } else {
        this.readFlow(['blockquote'], target);
      }
      return;
    }
    if (name === 'summary') {
      const spans: DshUiSpan[] = [];
      this.readInline(name, { bold: true }, spans, true);
      const buffer = target === undefined ? this.inline : target;
      this.addSpans(buffer, spans);
      this.addText('\n', PLAIN_STYLE, buffer);
      return;
    }
    if (name === 'figcaption') {
      const spans: DshUiSpan[] = [];
      this.readInline(name, { italic: true, tone: 'muted' }, spans, false);
      const buffer = target === undefined ? this.inline : target;
      this.addSpans(buffer, spans);
      this.addText('\n', PLAIN_STYLE, buffer);
      return;
    }
    if (name === 'dt' || name === 'dd') {
      const spans: DshUiSpan[] = [];
      this.readInline(name, name === 'dt' ? { bold: true } : PLAIN_STYLE, spans, false);
      const buffer = target === undefined ? this.inline : target;
      this.addSpans(buffer, spans);
      this.addText('\n', PLAIN_STYLE, buffer);
      return;
    }
    if (CONTAINERS.has(name)) {
      if (target === undefined) this.flush();
      this.readFlow([name], target);
      if (target === undefined) this.flush();
      return;
    }
    this.skipElement(name);
  }

  private readHeading(name: string, target: DshUiSpan[] | undefined): void {
    const spans: DshUiSpan[] = [];
    this.readInline(name, { bold: true }, spans, false);
    trimPartList(spans);
    if (!spans.length) return;
    if (target !== undefined) {
      this.addSpans(target, spans);
      this.addText('\n', PLAIN_STYLE, target);
      return;
    }
    this.flush();
    const level = Number(name.charAt(1));
    this.pushBlock({ kind: 'heading', parts: spans, level: Number.isFinite(level) ? level : 1 });
  }

  private readInline(name: string, parent: HtmlStyle, buffer: DshUiSpan[], allowBlocks: boolean): void {
    const style = mergeStyle(parent, name);
    while (this.index < this.tokens.length) {
      const token = this.tokens[this.index];
      if (token.kind === 'end') {
        if (token.name === name) {
          this.index++;
          return;
        }
        this.index++;
        continue;
      }
      if (token.kind === 'raw') {
        this.index++;
        continue;
      }
      const child = token.name;
      if (token.kind === 'start' && (child === 'br')) {
        this.index++;
        this.addText('\n', style, buffer);
        continue;
      }
      if (token.kind === 'start' && INLINE_TAGS.has(child)) {
        this.index++;
        this.readInline(child, style, buffer, allowBlocks);
        continue;
      }
      if (token.kind === 'start' && this.isBlockStart(child)) {
        if (allowBlocks) {
          this.index++;
          if (child === 'table' || child === 'pre' || child === 'ul' || child === 'ol' || child === 'blockquote') {
            this.skipElement(child);
          }
          continue;
        }
        return;
      }
      this.index++;
      if (token.kind === 'text') this.addText(token.text, style, buffer);
    }
  }

  private isBlockStart(name: string): boolean {
    return HEADINGS.has(name) || CONTAINERS.has(name) || name === 'ul' || name === 'ol' || name === 'table' ||
      name === 'pre' || name === 'blockquote' || name === 'dl' || name === 'dt' || name === 'dd' ||
      name === 'summary' || name === 'figcaption' || name === 'hr';
  }

  private parseList(ordered: boolean, depth: number): void {
    if (depth > MAX_LIST_DEPTH) throw new Error('list depth');
    let itemIndex = 0;
    while (this.index < this.tokens.length) {
      const token = this.tokens[this.index];
      if (token.kind === 'end' && (token.name === 'ul' || token.name === 'ol')) {
        this.index++;
        return;
      }
      if (token.kind === 'raw' || token.kind === 'text' || token.kind === 'end') {
        this.index++;
        continue;
      }
      this.index++;
      if (token.name === 'ul' || token.name === 'ol') {
        this.parseList(token.name === 'ol', depth + 1);
        continue;
      }
      if (token.name !== 'li') {
        this.skipElement(token.name);
        continue;
      }
      itemIndex++;
      this.flush();
      const block: DshUiBlock = {
        kind: 'list', parts: [], level: depth, marker: ordered ? itemIndex + '.' : '•',
      };
      this.pushBlock(block);
      this.readListItem(block, depth);
    }
  }

  private readListItem(block: DshUiBlock, depth: number): void {
    while (this.index < this.tokens.length) {
      const token = this.tokens[this.index];
      if (token.kind === 'end' && token.name === 'li') {
        this.index++;
        trimPartList(block.parts);
        return;
      }
      if (token.kind === 'end' && (token.name === 'ul' || token.name === 'ol')) {
        trimPartList(block.parts);
        return;
      }
      if (token.kind === 'raw') {
        this.index++;
        continue;
      }
      this.index++;
      if (token.kind === 'text') {
        this.addText(token.text, PLAIN_STYLE, block.parts);
        continue;
      }
      if (token.kind === 'end') continue;
      const name = token.name;
      if (name === 'ul' || name === 'ol') {
        this.parseList(name === 'ol', depth + 1);
      } else if (name === 'table') {
        this.parseTable();
      } else if (name === 'pre') {
        this.parsePre();
      } else if (name === 'br') {
        this.addText('\n', PLAIN_STYLE, block.parts);
      } else if (HEADINGS.has(name)) {
        this.readInline(name, { bold: true }, block.parts, false);
        this.addText('\n', PLAIN_STYLE, block.parts);
      } else if (INLINE_TAGS.has(name)) {
        this.readInline(name, PLAIN_STYLE, block.parts, false);
      } else if (this.isBlockStart(name) || name === 'li') {
        this.readBlock(name, block.parts);
      } else {
        this.skipElement(name);
      }
    }
    trimPartList(block.parts);
  }

  private parseTable(): void {
    const rows: DshUiCell[][] = [];
    let row: DshUiCell[] | undefined = undefined;
    let caption = '';
    while (this.index < this.tokens.length) {
      const token = this.tokens[this.index];
      if (token.kind === 'raw') {
        this.index++;
        continue;
      }
      if (token.kind === 'text') {
        this.index++;
        continue;
      }
      if (token.kind === 'end' && token.name === 'table') {
        this.index++;
        if (row !== undefined) rows.push(row);
        break;
      }
      this.index++;
      if (token.kind === 'end') {
        if (token.name === 'tr' && row !== undefined) {
          rows.push(row);
          row = undefined;
        }
        continue;
      }
      const name = token.name;
      if (name === 'caption') {
        const parts: DshUiSpan[] = [];
        this.readInline('caption', { italic: true, tone: 'muted' }, parts, false);
        caption = this.textOf(parts);
        continue;
      }
      if (name === 'tr') {
        if (row !== undefined) rows.push(row);
        row = [];
        if (rows.length > MAX_TABLE_ROWS) throw new Error('table rows');
        continue;
      }
      if (name === 'th' || name === 'td') {
        if (row === undefined) row = [];
        if (row.length >= MAX_TABLE_COLUMNS) throw new Error('table columns');
        const cell: DshUiCell = { parts: [], header: name === 'th' };
        this.readInline(name, name === 'th' ? { bold: true } : PLAIN_STYLE, cell.parts, true);
        trimPartList(cell.parts);
        row.push(cell);
        continue;
      }
      if (name === 'thead' || name === 'tbody' || name === 'tfoot' || name === 'colgroup' || name === 'col') continue;
      this.skipElement(name);
    }
    if (!rows.length) return;
    const width = rows[0].length;
    if (!width || rows.length > MAX_TABLE_ROWS) throw new Error('table rows');
    const block: DshUiBlock = { kind: 'table', parts: [], rows: rows };
    if (caption) block.label = caption;
    this.pushBlock(block);
  }

  private parsePre(): void {
    let text = '';
    while (this.index < this.tokens.length) {
      const token = this.tokens[this.index];
      if (token.kind === 'end' && token.name === 'pre') {
        this.index++;
        break;
      }
      this.index++;
      if (token.kind === 'text') {
        text += token.text;
      } else if (token.kind === 'start' && token.name === 'br') {
        text += '\n';
      }
    }
    const decoded = decodeEntities(text).replace(/^\r?\n/, '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
    this.consumeText(decoded.length);
    this.pushBlock({ kind: 'code', parts: [], text: decoded });
  }

  private rule(target: DshUiSpan[] | undefined): void {
    if (target !== undefined) {
      this.addText('\n', PLAIN_STYLE, target);
      return;
    }
    this.flush();
    this.pushBlock({ kind: 'rule', parts: [] });
  }

  private addText(raw: string, style: HtmlStyle, buffer: DshUiSpan[]): void {
    let text = decodeEntities(raw).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
    if (!text) return;
    text = text.replace(/\s+/g, ' ');
    if (!text) return;
    const last = buffer.length ? buffer[buffer.length - 1] : undefined;
    if (last === undefined || last.text.endsWith(' ')) {
      if (text.startsWith(' ')) text = text.slice(1);
    }
    if (!text) return;
    this.consumeText(text.length);
    const span: DshUiSpan = {
      text: text, bold: style.bold, italic: style.italic, underline: style.underline,
      strike: style.strike, code: style.code, tone: style.tone,
    };
    if (last !== undefined && sameStyle(last, span)) {
      last.text += text;
      return;
    }
    this.partCount++;
    if (this.partCount > MAX_PARTS) throw new Error('parts');
    buffer.push(span);
  }

  private addSpans(buffer: DshUiSpan[], spans: DshUiSpan[]): void {
    for (const span of spans) {
      this.consumeText(span.text.length);
      const last = buffer.length ? buffer[buffer.length - 1] : undefined;
      if (last !== undefined && sameStyle(last, span)) {
        last.text += span.text;
      } else {
        this.partCount++;
        if (this.partCount > MAX_PARTS) throw new Error('parts');
        buffer.push(span);
      }
    }
  }

  private textOf(parts: DshUiSpan[]): string {
    let text = '';
    for (const part of parts) text += part.text;
    return text;
  }

  private consumeText(length: number): void {
    this.textLength += length;
    if (this.textLength > DSH_UI_SOURCE_LIMIT) throw new Error('text budget');
  }

  private flush(): void {
    trimPartList(this.inline);
    if (!this.inline.length) return;
    this.pushBlock({ kind: 'paragraph', parts: this.inline });
    this.inline = [];
  }

  private pushBlock(block: DshUiBlock): void {
    if (this.blocks.length >= MAX_BLOCKS) throw new Error('block budget');
    this.blocks.push(block);
  }

  private skipElement(name: string): void {
    if (VOID_TAGS.has(name)) return;
    let depth = 1;
    while (this.index < this.tokens.length) {
      const token = this.tokens[this.index];
      this.index++;
      if (token.kind === 'start' && token.name === name && token.selfClose !== true) {
        depth++;
      } else if (token.kind === 'end' && token.name === name) {
        depth--;
        if (depth <= 0) return;
      }
    }
  }
}

function buildHtml(source: string): DshUiPreview | undefined {
  const parser = new HtmlParser(tokenizeHtml(source));
  const blocks = parser.parse();
  if (!blocks.length) return undefined;
  return { source: 'html', blocks: blocks };
}

/* ------------------------------------------------------------------------- *
 * dsh-ui：GenUI JSON 的只读文本子集
 * ------------------------------------------------------------------------- */

interface GenUiPair {
  key?: string | number;
  value?: string | number;
}

interface GenUiDiff {
  path?: string | number;
  oldText?: string | number;
  newText?: string | number;
}

interface GenUiTab {
  label?: string | number;
  items?: Array<GenUiNode | string | null>;
  content?: Array<GenUiNode | string | null>;
}

interface GenUiNode {
  type?: string;
  title?: string | number;
  label?: string | number;
  text?: string | number;
  content?: string | Array<GenUiNode | string | null>;
  value?: string | number;
  valueLabel?: string;
  target?: string | number;
  delta?: string | number;
  subtitle?: string;
  size?: string;
  variant?: string;
  kind?: string;
  preset?: string;
  when?: GenUiNode;
  filter?: string;
  sortField?: string;
  items?: Array<GenUiNode | string | null>;
  steps?: Array<GenUiNode | string | null>;
  body?: Array<GenUiNode | string | null>;
  pairs?: Array<GenUiPair | null>;
  columns?: Array<string | number>;
  headers?: Array<string | number>;
  rows?: Array<Array<string | number | null> | null>;
  data?: Array<Array<string | number | null> | null>;
  types?: string[];
  wrap?: boolean;
  total?: boolean;
  export?: boolean;
  code?: string;
  diffs?: Array<GenUiDiff | null>;
  tabs?: Array<GenUiTab | null>;
  name?: string;
  children?: Array<GenUiNode | string | null>;
  alt?: string;
  caption?: string;
  desc?: string;
  time?: string;
  src?: string;
  before?: GenUiImage;
  after?: GenUiImage;
}

interface GenUiImage {
  src?: string;
  alt?: string;
  caption?: string;
  label?: string;
}

const TONE_POSITIVE = 'positive';
const TONE_NEGATIVE = 'negative';
const TONE_ACCENT = 'accent';
const TONE_MUTED = 'muted';
const TONE_WARNING = 'warning';

function numericValue(value: string | number | null | undefined): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (value === null || value === undefined) return NaN;
  let text = String(value).trim().replace(/^[$¥€£]/, '').replace(/%$/, '');
  if (!text) return NaN;
  let factor = 1;
  const unit = text.charAt(text.length - 1).toLowerCase();
  if (unit === 'k') {
    factor = 1000;
    text = text.slice(0, -1);
  } else if (unit === 'm') {
    factor = 1000000;
    text = text.slice(0, -1);
  } else if (unit === 'b') {
    factor = 1000000000;
    text = text.slice(0, -1);
  } else if (text.charAt(text.length - 1) === '万') {
    factor = 10000;
    text = text.slice(0, -1);
  } else if (text.charAt(text.length - 1) === '亿') {
    factor = 100000000;
    text = text.slice(0, -1);
  }
  text = text.replace(/[,，\s]/g, '');
  if (!text) return NaN;
  const number = Number(text);
  return Number.isFinite(number) ? number * factor : NaN;
}

class GenUiBuilder {
  blocks: DshUiBlock[] = [];
  private nodes: number = 0;
  private chars: number = 0;

  renderSpec(spec: GenUiNode): void {
    const title = this.scalar(spec.title);
    if (title) this.heading(title, 2);
    this.renderNode(spec, 0);
  }

  renderArray(specs: GenUiNode[]): void {
    for (const spec of specs) {
      if (spec === null) continue;
      this.renderNode(spec, 0);
    }
  }

  private renderNode(node: GenUiNode, depth: number): void {
    this.nodes++;
    if (this.nodes > MAX_JSON_NODES || depth > MAX_JSON_DEPTH) throw new Error('node budget');
    if (node === null) return;
    const type = node.type === undefined ? '' : String(node.type);
    if (!type) {
      this.renderItems(node.items, depth);
      return;
    }
    if (node.when !== undefined) {
      this.note('条件内容暂不支持 / Conditional visibility unsupported');
      return;
    }
    if (node.filter !== undefined || node.sortField !== undefined) {
      this.note('筛选或排序暂不支持 / Filter and sort unsupported');
      return;
    }
    if (type === 'text') {
      this.textNode(node);
    } else if (type === 'hero' || type === 'stat') {
      this.stat(node);
    } else if (type === 'badge') {
      const label = this.scalar(node.label);
      if (label) this.push({ kind: 'badge', parts: [{ text: label, tone: TONE_ACCENT }], text: label, tone: TONE_ACCENT });
    } else if (type === 'divider') {
      this.push({ kind: 'rule', parts: [] });
    } else if (type === 'spacer') {
      return;
    } else if (type === 'progress') {
      this.progress(node);
    } else if (type === 'callout') {
      const title = this.scalar(node.title);
      const content = typeof node.content === 'string' ? this.clean(node.content) : '';
      const parts: DshUiSpan[] = [];
      if (content) parts.push({ text: content });
      this.push({ kind: 'callout', parts: parts, label: title, tone: TONE_WARNING });
    } else if (type === 'image') {
      this.image(node);
    } else if (type === 'compare') {
      this.note('对比图片暂不支持 / Image compare unsupported');
    } else if (type === 'code' || type === 'json') {
      this.codeBlock(type === 'code' ? (node.code ?? '') : this.stringify(node.value));
    } else if (type === 'list' || type === 'timeline' || type === 'steps') {
      this.list(node, depth);
    } else if (type === 'keyvalue') {
      this.keyvalue(node);
    } else if (type === 'table') {
      this.table(node);
    } else if (type === 'file-tree') {
      this.fileTree(node.items, 0);
    } else if (type === 'breadcrumb') {
      this.breadcrumb(node);
    } else if (type === 'avatar') {
      const name = this.scalar(node.name);
      if (name) this.push({ kind: 'badge', parts: [{ text: name, tone: TONE_ACCENT }], text: name, tone: TONE_ACCENT });
    } else if (type === 'diff') {
      this.diff(node);
    } else if (type === 'chart' || type === 'echart') {
      this.note('图表暂不支持原生预览 / Chart unsupported');
    } else if (type === 'tabs') {
      this.tabs(node, depth);
    } else if (type === 'accordion') {
      this.accordion(node, depth);
    } else if (type === 'row' || type === 'col' || type === 'grid' || type === 'card') {
      this.container(node, depth);
    } else {
      this.note('暂不支持 / Unsupported: ' + this.shortType(type));
    }
  }

  private textNode(node: GenUiNode): void {
    let content = '';
    if (typeof node.content === 'string') content = node.content;
    else content = this.scalar(node.text);
    if (!content) return;
    const size = node.size === undefined ? '' : node.size;
    if (size === 'h1' || size === 'h2' || size === 'h3') {
      this.heading(content, Number(size.charAt(1)));
    } else {
      this.push({ kind: 'paragraph', parts: [{ text: content }] });
    }
  }

  private stat(node: GenUiNode): void {
    const label = this.scalar(node.label);
    const value = this.scalar(node.value);
    const delta = this.scalar(node.delta);
    let tone = TONE_ACCENT;
    if (delta.startsWith('-')) tone = TONE_NEGATIVE;
    else if (delta.startsWith('+')) tone = TONE_POSITIVE;
    this.push({
      kind: 'stat', parts: [], label: label, valueText: value, delta: delta,
      subtitle: this.scalar(node.subtitle), tone: tone,
    });
  }

  private progress(node: GenUiNode): void {
    const raw = numericValue(node.value);
    if (!Number.isFinite(raw)) {
      this.note('进度值无效 / Progress value unsupported');
      return;
    }
    const clamped = Math.max(0, Math.min(100, raw));
    const label = this.scalar(node.label);
    const valueText = node.valueLabel !== undefined ? node.valueLabel : clamped + '%';
    const target = numericValue(node.target);
    this.push({ kind: 'progress', parts: [], label: label, value: clamped, valueText: valueText,
      target: Number.isFinite(target) ? Math.max(0, Math.min(100, target)) : undefined });
  }

  private image(node: GenUiNode): void {
    const alt = this.scalar(node.alt);
    const caption = this.scalar(node.caption);
    const text = alt || caption || '图片不可预览 / Image unavailable';
    this.note(text);
  }

  private list(node: GenUiNode, depth: number): void {
    const items = node.items !== undefined ? node.items : node.steps;
    if (items === undefined) {
      this.note('列表缺少条目 / List unsupported');
      return;
    }
    if (items.length > MAX_JSON_ITEMS) throw new Error('list items');
    for (const item of items) {
      if (item === null) continue;
      if (typeof item === 'string') {
        this.push({ kind: 'list', parts: [{ text: this.scalar(item) }], level: 0, marker: '•' });
        continue;
      }
      const child = item as GenUiNode;
      if (child.type !== undefined && child.type !== '') {
        this.renderNode(child, depth + 1);
        continue;
      }
      const parts: DshUiSpan[] = [];
      const title = this.scalar(child.title);
      if (title) parts.push({ text: title, bold: true });
      const descSource = child.desc !== undefined ? child.desc :
        (typeof child.content === 'string' ? child.content : undefined);
      const desc = this.scalar(descSource);
      if (desc) {
        if (parts.length) parts.push({ text: ' ' });
        parts.push({ text: desc });
      }
      const time = this.scalar(child.time);
      if (time) {
        if (parts.length) parts.push({ text: ' · ' });
        parts.push({ text: time, tone: TONE_MUTED });
      }
      if (!parts.length) continue;
      this.push({ kind: 'list', parts: parts, level: 0, marker: '•' });
    }
  }

  private keyvalue(node: GenUiNode): void {
    const pairs = node.pairs;
    if (pairs === undefined || !pairs.length) {
      this.note('键值缺少内容 / Key-value unsupported');
      return;
    }
    if (pairs.length > MAX_JSON_ITEMS) throw new Error('keyvalue items');
    for (const pair of pairs) {
      if (pair === null) continue;
      const parts: DshUiSpan[] = [];
      const key = this.scalar(pair.key);
      const value = this.scalar(pair.value);
      if (key) parts.push({ text: key + (value ? '  ' : ''), bold: true });
      if (value) parts.push({ text: value });
      if (parts.length) this.push({ kind: 'paragraph', parts: parts });
    }
  }

  private table(node: GenUiNode): void {
    const columns = node.columns !== undefined ? node.columns : node.headers;
    const rows = node.rows !== undefined ? node.rows : node.data;
    if (columns === undefined || rows === undefined || !columns.length) {
      this.note('表格结构不支持 / Table shape unsupported');
      return;
    }
    if (columns.length > MAX_TABLE_COLUMNS || rows.length > MAX_TABLE_ROWS) throw new Error('table size');
    const types = node.types === undefined ? [] : node.types;
    const output: DshUiCell[][] = [];
    const header: DshUiCell[] = [];
    for (const column of columns) {
      const text = this.scalar(column);
      header.push({ parts: text ? [{ text: text, bold: true }] : [], header: true });
    }
    output.push(header);
    for (let index = 0; index < rows.length; index++) {
      const raw = rows[index];
      if (raw === null || !Array.isArray(raw)) {
        this.note('表格行不支持 / Table row unsupported');
        return;
      }
      const cells: DshUiCell[] = [];
      for (let column = 0; column < columns.length; column++) {
        const value = column < raw.length ? raw[column] : '';
        const kind = column < types.length ? types[column] : 'text';
        const cell = this.tableCell(value, kind, index);
        if (cell === undefined) {
          this.note('表格单元格类型不支持 / Table cell type unsupported');
          return;
        }
        cells.push(cell);
      }
      output.push(cells);
    }
    this.push({ kind: 'table', parts: [], rows: output });
  }

  private tableCell(value: string | number | null, kind: string, rowIndex: number): DshUiCell | undefined {
    if (kind === 'index') return { parts: [{ text: String(rowIndex + 1) }] };
    if (kind === 'text' || kind === 'num' || kind === 'bar' || kind === 'spark') {
      const text = this.scalar(value);
      return { parts: text ? [{ text: text }] : [] };
    }
    if (kind === 'ring') {
      const text = this.scalar(value);
      return { parts: text ? [{ text: text, tone: TONE_ACCENT }] : [] };
    }
    if (kind === 'badge') {
      const text = this.scalar(value);
      return { parts: text ? [{ text: text, tone: TONE_ACCENT }] : [] };
    }
    if (kind === 'delta') {
      const text = this.scalar(value);
      const number = numericValue(value);
      let tone = TONE_MUTED;
      if (Number.isFinite(number) && number > 0) tone = TONE_POSITIVE;
      else if (Number.isFinite(number) && number < 0) tone = TONE_NEGATIVE;
      return { parts: text ? [{ text: text, tone: tone }] : [] };
    }
    return undefined;
  }

  private fileTree(items: Array<GenUiNode | string | null> | undefined, level: number): void {
    if (items === undefined) return;
    if (level > MAX_LIST_DEPTH) throw new Error('tree depth');
    for (const item of items) {
      if (item === null) continue;
      if (typeof item === 'string') {
        this.push({ kind: 'list', parts: [{ text: this.scalar(item) }], level: level, marker: '•' });
        continue;
      }
      const name = this.scalar(item.name);
      const children = item.children;
      const marker = children !== undefined && children.length ? '▸' : '•';
      this.push({ kind: 'list', parts: name ? [{ text: name }] : [], level: level, marker: marker });
      if (children !== undefined) this.fileTree(children, level + 1);
    }
  }

  private breadcrumb(node: GenUiNode): void {
    if (node.items === undefined) return;
    const names: string[] = [];
    for (const item of node.items) {
      const name = this.itemLabel(item);
      if (name) names.push(name);
    }
    if (names.length) this.paragraph(names.join(' › '));
  }

  private diff(node: GenUiNode): void {
    const diffs = node.diffs;
    if (diffs === undefined || !diffs.length) {
      this.note('差异缺少内容 / Diff unsupported');
      return;
    }
    if (diffs.length > MAX_DIFFS) throw new Error('diff size');
    for (const diff of diffs) {
      if (diff === null) continue;
      const path = this.scalar(diff.path);
      if (path) this.paragraph(path, TONE_ACCENT);
      if (diff.oldText === undefined || diff.oldText === null) {
        this.paragraph('新增文件 / New file');
      } else {
        this.codeBlock(this.scalar(diff.oldText));
      }
      if (diff.newText !== undefined && diff.newText !== null) this.codeBlock(this.scalar(diff.newText));
    }
  }

  private tabs(node: GenUiNode, depth: number): void {
    const tabs = node.tabs;
    if (tabs === undefined) return;
    if (tabs.length > MAX_JSON_ITEMS) throw new Error('tabs');
    for (const tab of tabs) {
      if (tab === null) continue;
      const label = this.scalar(tab.label);
      if (label) this.heading(label, 4);
      this.renderItems(tab.items !== undefined ? tab.items : tab.content, depth + 1);
    }
  }

  private accordion(node: GenUiNode, depth: number): void {
    const items = node.items;
    if (items === undefined) return;
    if (items.length > MAX_JSON_ITEMS) throw new Error('accordion');
    for (const item of items) {
      if (item === null || typeof item === 'string') continue;
      const title = this.scalar(item.title);
      if (title) this.heading(title, 4);
      this.renderItems(item.items, depth + 1);
    }
  }

  private container(node: GenUiNode, depth: number): void {
    const title = this.scalar(node.title);
    if (title) this.heading(title, 4);
    this.renderItems(node.items !== undefined ? node.items : node.body, depth);
  }

  private renderItems(items: Array<GenUiNode | string | null> | undefined, depth: number): void {
    if (items === undefined) return;
    if (items.length > MAX_JSON_ITEMS) throw new Error('items');
    for (const item of items) {
      if (item === null) continue;
      if (typeof item === 'string') {
        this.paragraph(this.scalar(item));
      } else {
        this.renderNode(item as GenUiNode, depth + 1);
      }
    }
  }

  private codeBlock(text: string): void {
    if (!text) return;
    this.consumeChars(text.length);
    this.push({ kind: 'code', parts: [], text: text });
  }

  private paragraph(text: string, tone?: string): void {
    if (!text) return;
    this.push({ kind: 'paragraph', parts: tone === undefined ? [{ text: text }] : [{ text: text, tone: tone }] });
  }

  private heading(text: string, level: number): void {
    if (!text) return;
    this.push({ kind: 'heading', parts: [{ text: text }], level: level });
  }

  private note(text: string): void {
    this.consumeChars(text.length);
    this.push({ kind: 'note', parts: [{ text: text }], text: text });
  }

  private scalar(value: string | number | boolean | null | undefined): string {
    if (value === undefined || value === null) return '';
    if (typeof value === 'string') return this.clean(value);
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    return '';
  }

  private itemLabel(item: GenUiNode | string | null): string {
    if (item === null) return '';
    if (typeof item === 'string') return this.scalar(item);
    const label = this.scalar(item.label);
    return label ? label : this.scalar(item.title);
  }

  private stringify(value: string | number | undefined): string {
    if (value === undefined) return '';
    try {
      return JSON.stringify(value, null, 2);
    } catch (error) {
      return this.scalar(value);
    }
  }

  private clean(text: string): string {
    const cleaned = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
    this.consumeChars(cleaned.length);
    return cleaned;
  }

  private consumeChars(length: number): void {
    this.chars += length;
    if (this.chars > DSH_UI_SOURCE_LIMIT) throw new Error('text budget');
  }

  private shortType(type: string): string {
    const clean = this.clean(type);
    return clean.length > 40 ? clean.slice(0, 40) + '…' : clean;
  }

  private push(block: DshUiBlock): void {
    if (this.blocks.length >= MAX_BLOCKS) throw new Error('block budget');
    this.blocks.push(block);
  }
}

function buildGenUi(source: string): DshUiPreview | undefined {
  const parsed = JSON.parse(source) as GenUiNode | GenUiNode[] | null;
  if (parsed === null) return undefined;
  const builder = new GenUiBuilder();
  if (Array.isArray(parsed)) {
    builder.renderArray(parsed as GenUiNode[]);
  } else if (typeof parsed === 'object') {
    builder.renderSpec(parsed as GenUiNode);
  } else {
    return undefined;
  }
  if (!builder.blocks.length) return undefined;
  return { source: 'dsh-ui', blocks: builder.blocks };
}
