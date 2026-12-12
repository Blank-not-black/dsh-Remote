export interface InlinePart {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  math?: boolean;
  href?: string;
}

export interface MarkdownCell {
  parts: InlinePart[];
  align: 'left' | 'center' | 'right';
}

type MarkdownKind = 'paragraph' | 'plain' | 'heading' | 'quote' | 'list' | 'rule' | 'code' | 'table' | 'math';

export interface MarkdownBlock {
  kind: MarkdownKind;
  text: string;
  parts: InlinePart[];
  level?: number;
  lineCount?: number;
  marker?: string;
  language?: string;
  info?: string;
  closed?: boolean;
  rows?: MarkdownCell[][];
}

export const MARKDOWN_LIMIT = 200000;
const MAX_BLOCKS = 300;
const MAX_INLINE = 8000;
const MAX_INLINE_PARTS = 256;
const MAX_RENDER_NODES = 3200;
const MAX_TABLE_COLUMNS = 12;
const MAX_TABLE_ROWS = 60;

const HEADING = /^ {0,3}(#{1,6})[ \t]+([^\r\n]*)$/;
const QUOTE = /^ {0,3}>[ \t]?([^\r\n]*)$/;
const ITEM = /^([ \t]*)([-+*]|\d{1,9}[.)])[ \t]+([^\r\n]*)$/;
const RULE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const FENCE = /^( {0,3})(`{3,}|~{3,})([^\r\n]*)$/;

function lineText(raw: string): string {
  return raw.replace(/(?:\r\n|\r|\n)$/, '');
}

function fence(line: string): RegExpMatchArray | null {
  const match = line.match(FENCE);
  return match && (match[2][0] !== '`' || !match[3].includes('`')) ? match : null;
}

export function isWebLink(target: string): boolean {
  const authority = target.match(/^https?:\/\/([^/?#]+)(?:[/?#]|$)/i);
  return !!authority && !authority[1].includes('@') && !/[\s<>\\\x00-\x1f\x7f]/.test(target);
}

// Plain ArkUI text only. Unsupported syntax stays verbatim, including delimiters.
const MATH_LIMIT = 4096;
const INLINE_FORMULA = /(?<![\\$])\$(?![\s$])(?:\\[^\r\n]|(?!\]\()[^$\x60\\\r\n])+(?<!\s)\$(?![\d$])|\\\((?:\\(?!\))[^\r\n]|[^\x60\\\r\n])+\\\)/;
const INLINE_TOKEN = /\\([\\`*_~[\]()!|])|(?<!`)(`+)([^\r\n]*?)\2(?!`)|(!?)\[([^\]\r\n]{1,2048})\]\(([^()\s]+)\)|(\*\*\*|___|\*\*|__|~~|\*|_)(\S(?:[^\r\n]*?\S)?)\7/;
const MATH_SYMBOLS: Record<string, string> = {
  'alpha': 'α', 'beta': 'β', 'gamma': 'γ', 'delta': 'δ', 'epsilon': 'ε', 'theta': 'θ', 'lambda': 'λ', 'mu': 'μ',
  'pi': 'π', 'rho': 'ρ', 'sigma': 'σ', 'phi': 'φ', 'omega': 'ω', 'Gamma': 'Γ', 'Delta': 'Δ', 'Theta': 'Θ',
  'Lambda': 'Λ', 'Pi': 'Π', 'Sigma': 'Σ', 'Phi': 'Φ', 'Omega': 'Ω', 'times': '×', 'cdot': '⋅', 'div': '÷',
  'pm': '±', 'le': '≤', 'leq': '≤', 'ge': '≥', 'geq': '≥', 'ne': '≠', 'neq': '≠', 'approx': '≈', 'to': '→',
  'in': '∈', 'notin': '∉', 'infty': '∞', 'partial': '∂', 'sum': '∑', 'prod': '∏', 'int': '∫', 'ldots': '…',
  'cdots': '⋯', 'langle': '⟨', 'rangle': '⟩', 'quad': ' ', 'qquad': '  ', 'sin': 'sin', 'cos': 'cos',
  'tan': 'tan', 'log': 'log', 'ln': 'ln', 'lim': 'lim', 'exp': 'exp', 'max': 'max', 'min': 'min'
};

function scriptText(text: string, upper: boolean): string {
  const ordinary = upper ? '0123456789+−=()in' : '0123456789+−=()aehijklmnoprstuvx';
  const raised = upper ? '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁱⁿ' : '₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ';
  let out = '';
  for (const ch of text) {
    const index = ordinary.indexOf(ch);
    if (index < 0) return (upper ? '^' : '_') + '(' + text + ')';
    out += raised.charAt(index);
  }
  return out;
}

function groupedMath(text: string): string {
  return text.length === 1 || /^\d+(\.\d+)?$/.test(text) ? text : '(' + text + ')';
}

class FormulaReader {
  private tokens: string[];
  private index: number = 0;

  constructor(source: string) {
    this.tokens = source.match(/\\(?:[a-zA-Z]+|.)|[^\s]/g) ?? [];
  }

  private atom(depth: number): string {
    if (depth > 24 || this.index >= this.tokens.length) throw new Error('math limit');
    const token = this.tokens[this.index++];
    if (token === '{') return this.read(depth + 1, '}');
    if (token === '\\frac' || token === '\\dfrac' || token === '\\tfrac') {
      return groupedMath(this.atom(depth + 1)) + '⁄' + groupedMath(this.atom(depth + 1));
    }
    if (token === '\\sqrt') {
      let root = '√';
      if (this.tokens[this.index] === '[') {
        this.index++;
        const order = this.read(depth + 1, ']');
        root = order === '3' ? '∛' : order === '4' ? '∜' : scriptText(order, true) + root;
      }
      return root + groupedMath(this.atom(depth + 1));
    }
    if (token === '\\mathbb') {
      const set = this.atom(depth + 1);
      const at = 'CHNPQRZ'.indexOf(set);
      if (set.length !== 1 || at < 0) throw new Error('set');
      return 'ℂℍℕℙℚℝℤ'.charAt(at);
    }
    if (token === '\\left' || token === '\\right') {
      const symbol = this.atom(depth + 1);
      if (symbol === '.') return '';
      if (!'()[]{}|‖⟨⟩'.includes(symbol)) throw new Error('delimiter');
      return symbol;
    }
    if (token.startsWith('\\')) {
      const key = token.slice(1);
      if (key.length === 1 && '{}$%&_#'.includes(key)) return key;
      if (key === '|') return '‖';
      if (key.length === 1 && ',:; '.includes(key)) return ' ';
      const symbol = MATH_SYMBOLS[key];
      if (typeof symbol !== 'string') throw new Error('command');
      return symbol;
    }
    if (/^[a-zA-Z0-9+\-=<>*.,:;!?/()[\]|&%α-ωΑ-Ω]$/.test(token)) return token === '-' ? '−' : token;
    throw new Error('token');
  }

  read(depth: number = 0, end: string = ''): string {
    let text = '';
    while (this.index < this.tokens.length && this.tokens[this.index] !== end) {
      const base = this.atom(depth);
      let lower = '';
      let upper = '';
      while (this.tokens[this.index] === '_' || this.tokens[this.index] === '^') {
        const marker = this.tokens[this.index++];
        if (marker === '_' && !lower) lower = scriptText(this.atom(depth + 1), false);
        else if (marker === '^' && !upper) upper = scriptText(this.atom(depth + 1), true);
        else throw new Error('duplicate script');
      }
      text += (lower || upper ? groupedMath(base) : base) + lower + upper;
    }
    if (!text || (end && this.tokens[this.index++] !== end)) throw new Error('incomplete');
    return text;
  }
}

function formulaText(source: string): string {
  if (!source.trim() || source.length > MATH_LIMIT) return '';
  try {
    return new FormulaReader(source).read();
  } catch {
    return '';
  }
}

function displayFormula(lines: string[], start: number): MarkdownBlock | undefined {
  const line = lines[start].trim();
  const close = line.startsWith('$$') ? '$$' : '\\]';
  let end = start;
  if (line.length === 2) {
    let length = 0;
    for (end++; end < lines.length && lines[end].trim() !== close; end++) {
      length += lines[end].length + 1;
      if (length > MAX_INLINE || fence(lines[end])) return undefined;
    }
    if (end >= lines.length) return undefined;
  } else if (line.length < 5 || !line.endsWith(close)) {
    return undefined;
  }
  const raw = lines.slice(start, end + 1).join('\n').trim();
  const math = formulaText(raw.slice(2, -2));
  return { kind: 'math', text: raw, parts: [{ text: math || raw }], lineCount: end - start + 1 };
}

export function inlineParts(text: string, depth: number = 0): InlinePart[] {
  if (!text || text.length > MAX_INLINE || depth > 2) return [{ text: text }];
  const token = new RegExp(INLINE_FORMULA.source + '|' + INLINE_TOKEN.source, 'g');
  const parts: InlinePart[] = [];
  let offset = 0;
  let match = token.exec(text);
  while (match) {
    if (parts.length >= MAX_INLINE_PARTS) return [{ text: text }];
    if (match.index > offset) parts.push({ text: text.slice(offset, match.index) });
    if (match[0].startsWith('$') || (match[0].startsWith('\\(') && !match[1])) {
      const delimiter: number = match[0].charAt(0) === '$' ? 1 : 2;
      const math = formulaText(match[0].slice(delimiter, match[0].length - delimiter));
      parts.push({ text: math || match[0], math: !!math });
    } else if (match[1]) {
      parts.push({ text: match[1] === '(' ? match[0] : match[1] });
    } else if (match[2]) {
      const code = match[3];
      const padded = code.startsWith(' ') && code.endsWith(' ') && !!code.trim();
      parts.push({ text: padded ? code.slice(1, -1) : code, code: true });
    } else if (match[5]) {
      if (!match[4] && isWebLink(match[6])) {
        for (const part of inlineParts(match[5], depth + 1)) {
          part.href = match[6];
          parts.push(part);
        }
      } else {
        parts.push({ text: match[0] });
      }
    } else {
      const marker = match[7];
      const after = match.index + match[0].length;
      if (marker[0] === '_' && (/\w/.test(text.charAt(match.index - 1)) || /\w/.test(text.charAt(after)))) {
        parts.push({ text: match[0] });
      } else {
        for (const part of inlineParts(match[8], depth + 1)) {
          if (marker === '~~') part.strike = true;
          else {
            if (marker.length >= 2) part.bold = true;
            if (marker.length !== 2) part.italic = true;
          }
          parts.push(part);
        }
      }
    }
    offset = match.index + match[0].length;
    match = token.exec(text);
  }
  if (offset < text.length) parts.push({ text: text.slice(offset) });
  return parts.length <= MAX_INLINE_PARTS ? parts : [{ text: text }];
}

function pipeCells(line: string): string[] {
  const raw = line.trim();
  if (raw.length > MAX_INLINE) return [];
  const cells: string[] = [];
  let start = 0;
  let codeTicks = 0;
  const formula = new RegExp(INLINE_FORMULA.source, 'y');
  for (let index = 0; index < raw.length; index++) {
    if (!codeTicks && (raw[index] === '$' || raw[index] === '\\')) {
      formula.lastIndex = index;
      if (formula.test(raw)) {
        index = formula.lastIndex - 1;
        continue;
      }
    }
    if (raw[index] === '\\' && !codeTicks) {
      index++;
    } else if (raw[index] === '`') {
      let end = index + 1;
      while (raw[end] === '`') end++;
      const length = end - index;
      if (!codeTicks) codeTicks = length;
      else if (length === codeTicks) codeTicks = 0;
      index = end - 1;
    } else if (raw[index] === '|' && !codeTicks) {
      cells.push(raw.slice(start, index).trim());
      start = index + 1;
    }
  }
  if (!cells.length) return [];
  cells.push(raw.slice(start).trim());
  if (raw.startsWith('|')) cells.shift();
  if (start === raw.length) cells.pop();
  return cells;
}

function tableLayout(header: string, divider: string): string[] {
  if (!header.includes('|') || !divider.includes('|')) return [];
  const columns = pipeCells(header);
  const styles = pipeCells(divider);
  return columns.length > 0 && columns.length <= MAX_TABLE_COLUMNS && styles.length === columns.length &&
    styles.every(style => /^:?-{3,}:?$/.test(style)) ? styles : [];
}

function tableRow(cells: string[], styles: string[]): MarkdownCell[] {
  return cells.map((cell, index): MarkdownCell => {
    const style = styles[index];
    return { parts: inlineParts(cell), align: style.endsWith(':') ? style.startsWith(':') ? 'center' : 'right' : 'left' };
  });
}

function block(kind: MarkdownKind, text: string, level?: number, marker?: string): MarkdownBlock {
  return { kind: kind, text: text, parts: kind === 'plain' ? [] : inlineParts(text), level: level, marker: marker };
}

const DISPLAY_MATH = /^\s*(?:\$\$(?!\$)|\\\[)/;

function startsBlock(line: string): boolean {
  return !line.trim() || DISPLAY_MATH.test(line) || !!fence(line) || HEADING.test(line) || QUOTE.test(line) || RULE.test(line) || ITEM.test(line);
}

export function parseMarkdown(source: string): MarkdownBlock[] {
  if (!source) return [];
  if (source.length > MARKDOWN_LIMIT) return [block('plain', source)];
  const raw = source.match(/[^\r\n]+(?:\r\n|\r|\n)?|\r\n|\r|\n/g) ?? [];
  const lines = raw.map(lineText);
  const blocks: MarkdownBlock[] = [];
  let nodes = 0;
  let index = 0;
  while (index < lines.length) {
    if (blocks.length >= MAX_BLOCKS) return [block('plain', source)];
    const line = lines[index++];
    if (!line.trim()) continue;

    const open = fence(line);
    const heading = line.match(HEADING);
    const quote = line.match(QUOTE);
    const item = line.match(ITEM);
    const formula = DISPLAY_MATH.test(line) ? displayFormula(lines, index - 1) : undefined;
    if (formula) {
      blocks.push(formula);
      index += (formula.lineCount ?? 1) - 1;
    } else if (open) {
      const close = new RegExp('^ {0,3}' + open[2][0] + '{' + open[2].length + ',}[ \\t]*$');
      const indent = new RegExp('^ {0,' + open[1].length + '}');
      const body: string[] = [];
      while (index < lines.length && !close.test(lines[index])) body.push(raw[index++].replace(indent, ''));
      const closed = index < lines.length;
      if (closed) index++;
      const info = open[3].trim();
      const hint = info.split(/\s+/, 1)[0];
      blocks.push({ kind: 'code', parts: [], text: lineText(body.join('')), closed: closed,
        language: /^[A-Za-z0-9_+.-]{1,30}$/.test(hint) ? hint : '',
        info: info.length > 64 ? info.slice(0, 64) : info });
    } else if (heading) {
      blocks.push(block('heading', heading[2].replace(/[ \t]+#+[ \t]*$/, ''), heading[1].length));
    } else if (RULE.test(line)) {
      blocks.push(block('rule', ''));
    } else if (quote) {
      const body = [quote[1]];
      let next = lines[index]?.match(QUOTE);
      while (next) {
        body.push(next[1]);
        index++;
        next = lines[index]?.match(QUOTE);
      }
      blocks.push(block('quote', body.join('\n')));
    } else if (item) {
      const task = item[3].match(/^\[([xX ])\][ \t]+([^\r\n]*)$/);
      const bullet = item[2].length === 1 ? '•' : item[2];
      blocks.push(block('list', task ? task[2] : item[3], Math.min(4, Math.floor(item[1].length / 2)),
        task ? task[1] === ' ' ? '☐' : '☑' : bullet));
    } else {
      const styles = tableLayout(line, lines[index] ?? '');
      if (styles.length) {
        const start = index - 1;
        const rows = [tableRow(pipeCells(line), styles)];
        index++;
        while (index < lines.length && rows.length < MAX_TABLE_ROWS) {
          const cells = pipeCells(lines[index]);
          if (cells.length !== styles.length) break;
          rows.push(tableRow(cells, styles));
          index++;
        }
        blocks.push({ kind: 'table', text: raw.slice(start, index).join(''), parts: [], rows: rows });
      } else {
        const body = [line];
        while (index < lines.length && !startsBlock(lines[index]) && !tableLayout(lines[index], lines[index + 1] ?? '').length) {
          body.push(lines[index++]);
        }
        blocks.push(block('paragraph', body.join('\n')));
      }
    }
    const last = blocks[blocks.length - 1];
    nodes += 1 + last.parts.length;
    for (const row of last.rows ?? []) {
      for (const cell of row) nodes += 1 + cell.parts.length;
    }
    if (nodes > MAX_RENDER_NODES) return [block('plain', source)];
  }
  return blocks;
}
