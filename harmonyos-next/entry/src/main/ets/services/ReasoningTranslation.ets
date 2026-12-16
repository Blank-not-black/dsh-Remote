/*
 * 思考过程机器翻译：读取官方 cot-translation 插件持久化在 Session 里的
 * plugin:translator/request|result 记录，并按官方客户端相同的分段规则只翻译
 * 展开后可见的已完结段落。原文始终来自 Session 事件，客户端不直连任何外部
 * 翻译服务，也不发起新的模型请求。
 *
 * 本文件不含 ArkTS/ArkUI 专属导入，Node 测试可用 stripTypeScriptTypes 后直接运行。
 */

/** activity.js 最多渲染这么多 UTF-16 单元，翻译更多只会浪费请求。 */
export const REASONING_SOURCE_LIMIT: number = 12000;
/** 所有翻译索引都是纯内存缓存，长会话必须按硬上限淘汰，不能随历史增长。 */
export const REASONING_PENDING_LIMIT: number = 512;
export const REASONING_SOURCE_RECORD_LIMIT: number = 512;
export const REASONING_LANGUAGE_RECORD_LIMIT: number = 512;
const MAX_ROWS: number = 300;
const DEFAULT_MAX_TEXT_CHARS: number = 4000;
const LIMITS_TTL_MS: number = 5 * 60 * 1000;
const MISSING_LIMITS_TTL_MS: number = 60 * 1000;

export interface ReasoningFragment {
  text: string;
  suffix: string;
  complete: boolean;
}

export interface ReasoningComposeResult {
  text: string;
  translated: number;
  total: number;
}

export interface ReasoningTranslationPreferences {
  provider?: string;
  targetLanguage?: string;
}

/** `cotTranslation.limits` 返回的官方快照。 */
export interface ReasoningTranslationSnapshot {
  maxTextChars?: number;
  preferences?: ReasoningTranslationPreferences;
  availableProviders?: string[];
}

/** `cotTranslation.translate` 的请求体。 */
export interface ReasoningTranslateRequest {
  text: string;
  targetLanguage: string;
  sessionId: string;
  provider?: string;
}

/** 一条 Session 事件（或历史页里的 event 字段）。 */
export interface ReasoningTranslationEventData {
  text?: string;
  targetLanguage?: string;
  provider?: string;
  requestSeq?: number;
}

export interface ReasoningTranslationEvent {
  type?: string;
  seq?: number;
  data?: Object;
}

export interface ReasoningTranslationView {
  text: string;
  translated: number;
  total: number;
  view: string;
  pending: boolean;
  failed: boolean;
  ready: boolean;
}

interface TranslatorRequest {
  text: string;
  targetLanguage: string;
  provider: string;
}

interface TranslatorRecord {
  text: string;
  targetLanguage: string;
  provider: string;
  seq: number;
}

interface ReasoningRow {
  source: string;
  fragments: ReasoningFragment[];
  values: Map<string, string>;
  view: string;
  pending: boolean;
  failed: boolean;
  requested: boolean;
}

interface FailureFacts {
  message?: string;
  rpcRejected?: boolean;
  rejected?: boolean;
}

function safeText(value: string | undefined): string {
  return typeof value === 'string' ? value : '';
}

export function normalizeLanguage(value?: string): string {
  const tag = safeText(value).trim().toLowerCase();
  if (!tag || tag === 'auto') return '';
  return tag.split('-')[0];
}

/**
 * 与官方 GUI 消费端相同的分段：段落之间是空行；超过 Host 限制的段落按空白
 * 切分，不拆 UTF-16 代理对，尾部空白放进 suffix。
 */
export function splitReasoning(text: string, running: boolean, maxTextChars: number): ReasoningFragment[] {
  const source = typeof text === 'string' ? text : '';
  const limit = Number.isSafeInteger(maxTextChars) && maxTextChars >= 2 ? maxTextChars : DEFAULT_MAX_TEXT_CHARS;
  const result: ReasoningFragment[] = [];
  const separator = /\r?\n(?:[\t ]*\r?\n)+/g;
  let start = 0;
  for (;;) {
    const match = separator.exec(source);
    const matched = match !== null;
    const matchIndex = matched ? match.index : source.length;
    const matchText = matched ? match[0] : '';
    let remaining = source.slice(start, matchIndex);
    while (remaining.length > limit) {
      let cut = limit;
      if (/[\uD800-\uDBFF]/.test(remaining.charAt(cut - 1))) cut -= 1;
      const whitespace = remaining.slice(0, cut).search(/\s+\S*$/);
      if (whitespace > 0) cut = whitespace;
      const piece = remaining.slice(0, cut);
      remaining = remaining.slice(cut);
      const suffixMatch = remaining.match(/^\s+/);
      const suffix = suffixMatch === null ? '' : suffixMatch[0];
      remaining = remaining.slice(suffix.length);
      result.push({ text: piece, suffix: suffix, complete: true });
    }
    result.push({ text: remaining, suffix: matchText, complete: matched || !running });
    if (!matched) return result;
    start = matchIndex + matchText.length;
  }
}

/** 用已缓存的译文替换完结片段；未翻译或仍在流式增长的片段保留原文。 */
export function composeFragments(fragments: ReasoningFragment[],
  lookup: (text: string) => string | undefined): ReasoningComposeResult {
  const list = Array.isArray(fragments) ? fragments : [];
  const translate = typeof lookup === 'function' ? lookup : (): string | undefined => undefined;
  let text = '';
  let translated = 0;
  let total = 0;
  for (const fragment of list) {
    const source = fragment === undefined || fragment === null ? '' : safeText(fragment.text);
    const suffix = fragment === undefined || fragment === null ? '' : safeText(fragment.suffix);
    const translatable = fragment !== undefined && fragment !== null && fragment.complete === true && source.trim() !== '';
    const value = translatable ? translate(source) : undefined;
    if (translatable) total += 1;
    if (typeof value === 'string' && value !== '') {
      text += value + suffix;
      translated += 1;
    } else {
      text += source + suffix;
    }
  }
  return { text: text, translated: translated, total: total };
}

function validSeq(value?: number): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function eventData(event: ReasoningTranslationEvent): ReasoningTranslationEventData | undefined {
  if (!event || typeof event.type !== 'string' || !event.data || typeof event.data !== 'object') return undefined;
  return event.data as ReasoningTranslationEventData;
}

/**
 * 按精确原文索引 `plugin:translator/*` 记录。同一原文后到的结果获胜；按语言
 * 另存一份，切换 Host 目标语言后可以复用旧译文而不再计费。
 *
 * request/result 只保留尚未配对的半边，配对成功后立即删除；四个 Map 都按
 * 插入顺序淘汰最旧项，长会话的内存占用不会随历史页无限增长。
 */
export class ReasoningTranslationIndex {
  private readonly requests: Map<number, TranslatorRequest> = new Map<number, TranslatorRequest>();
  private readonly results: Map<number, string> = new Map<number, string>();
  private readonly bySource: Map<string, TranslatorRecord> = new Map<string, TranslatorRecord>();
  private readonly byLanguage: Map<string, TranslatorRecord> = new Map<string, TranslatorRecord>();

  private trimOldest<K, V>(map: Map<K, V>, limit: number): void {
    while (map.size > limit) {
      const oldest = Array.from(map.keys())[0];
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  private store(request: TranslatorRequest, text: string, seq: number): void {
    if (!request || typeof request.text !== 'string' || !request.text) return;
    if (typeof text !== 'string' || !text) return;
    const record: TranslatorRecord = {
      text: text,
      targetLanguage: safeText(request.targetLanguage),
      provider: safeText(request.provider),
      seq: seq,
    };
    const previous = this.bySource.get(request.text);
    if (previous === undefined || previous.seq <= seq) {
      this.bySource.set(request.text, record);
      this.trimOldest(this.bySource, REASONING_SOURCE_RECORD_LIMIT);
    }
    const languageKey = request.text + '\u0000' + normalizeLanguage(record.targetLanguage);
    const prior = this.byLanguage.get(languageKey);
    if (prior === undefined || prior.seq <= seq) {
      this.byLanguage.set(languageKey, record);
      this.trimOldest(this.byLanguage, REASONING_LANGUAGE_RECORD_LIMIT);
    }
  }

  private resolve(seq: number): void {
    const request = this.requests.get(seq);
    const result = this.results.get(seq);
    if (request === undefined || result === undefined) return;
    this.store(request, result, seq);
    // 已进入 bySource/byLanguage 的译文不再需要原始半边。
    this.requests.delete(seq);
    this.results.delete(seq);
  }

  /** 应用一条已提交的 Session 事件；非翻译记录返回 false。 */
  apply(event?: ReasoningTranslationEvent): boolean {
    const data = event === undefined ? undefined : eventData(event);
    if (!event || data === undefined) return false;
    if (event.type === 'plugin:translator/request') {
      if (typeof data.text !== 'string' || !data.text) return false;
      const seq = Number(event.seq);
      if (!validSeq(seq)) return false;
      const request: TranslatorRequest = { text: data.text, targetLanguage: safeText(data.targetLanguage),
        provider: safeText(data.provider) };
      this.requests.set(seq, request);
      this.resolve(seq);
      this.trimOldest(this.requests, REASONING_PENDING_LIMIT);
      return true;
    }
    if (event.type === 'plugin:translator/result') {
      if (typeof data.text !== 'string' || !data.text) return false;
      const seq = Number(data.requestSeq);
      if (!validSeq(seq)) return false;
      this.results.set(seq, data.text);
      this.resolve(seq);
      this.trimOldest(this.results, REASONING_PENDING_LIMIT);
      return true;
    }
    return false;
  }

  /** 保留本客户端刚收到的译文（历史记录尚未加载时也能立即显示）。 */
  remember(text: string, translated: string, targetLanguage?: string, provider?: string): void {
    if (typeof text !== 'string' || !text || typeof translated !== 'string' || !translated) return;
    const request: TranslatorRequest = { text: text, targetLanguage: safeText(targetLanguage), provider: safeText(provider) };
    this.store(request, translated, Number.MAX_SAFE_INTEGER);
  }

  /**
   * language 为空时接受最新记录；否则按语言（忽略地区后缀）筛选。思考行总是
   * 传入当前目标语言，避免 auto/偏好切换后误用另一种语言的旧译文。
   */
  lookup(text: string, language?: string): string | undefined {
    const wanted = normalizeLanguage(language);
    const hit = wanted ? this.byLanguage.get(text + '\u0000' + wanted) : this.bySource.get(text);
    return hit === undefined ? undefined : hit.text;
  }

  clear(): void {
    this.requests.clear();
    this.results.clear();
    this.bySource.clear();
    this.byLanguage.clear();
  }

  get size(): number {
    return this.bySource.size;
  }

  get languageCount(): number {
    return this.byLanguage.size;
  }

  get requestCount(): number {
    return this.requests.size;
  }

  get resultCount(): number {
    return this.results.size;
  }
}

/**
 * 单个连接的翻译控制器。会话/连接切换只做失效标记，晚到的 Host 结果不会写进
 * 新会话；译文按片段保存，失败时继续显示原文并允许用户重试。
 */
export class ReasoningTranslation {
  private readonly loadLimits: () => Promise<ReasoningTranslationSnapshot>;
  private readonly translate: (request: ReasoningTranslateRequest) => Promise<string>;
  private readonly language: () => string;
  private readonly onChange: () => void;
  private readonly records: ReasoningTranslationIndex = new ReasoningTranslationIndex();
  private readonly rows: Map<string, ReasoningRow> = new Map<string, ReasoningRow>();
  private readonly pending: Set<string> = new Set<string>();
  private session: string = '';
  private enabled: boolean = false;
  private known: boolean = false;
  private limitsAt: number = 0;
  private limitsPromise?: Promise<boolean> = undefined;
  private maxTextChars: number = DEFAULT_MAX_TEXT_CHARS;
  private preferences?: ReasoningTranslationPreferences = undefined;
  private rowLanguage: string = '';
  private requestGeneration: number = 0;

  constructor(loadLimits: () => Promise<ReasoningTranslationSnapshot>,
    translate: (request: ReasoningTranslateRequest) => Promise<string>,
    language: () => string,
    onChange: () => void) {
    this.loadLimits = loadLimits;
    this.translate = translate;
    this.language = language;
    this.onChange = onChange;
  }

  get enabledNow(): boolean {
    return this.enabled;
  }

  get recordCount(): number {
    return this.records.size;
  }

  get rowCount(): number {
    return this.rows.size;
  }

  get currentSession(): string {
    return this.session;
  }

  /** 切换会话：清空记录、行与在途请求；Host 能力快照保留，避免每次切换都重查。 */
  setSession(sessionId: string): void {
    const next = typeof sessionId === 'string' ? sessionId : '';
    if (next === this.session) return;
    this.session = next;
    this.records.clear();
    this.rows.clear();
    this.pending.clear();
    this.requestGeneration++;
    this.limitsPromise = undefined;
  }

  /** 断开连接或切换主机：所有 Host 偏好、译文与在途请求全部失效。 */
  reset(): void {
    this.session = '';
    this.enabled = false;
    this.known = false;
    this.limitsAt = 0;
    this.maxTextChars = DEFAULT_MAX_TEXT_CHARS;
    this.preferences = undefined;
    this.records.clear();
    this.rows.clear();
    this.pending.clear();
    this.requestGeneration++;
    this.limitsPromise = undefined;
  }

  /** 强制重读 Host 偏好（翻译请求被拒绝后使用）。 */
  refresh(): Promise<boolean> {
    return this.ensureLimits(true);
  }

  /** 应用历史页/实时帧中的官方翻译记录；只接受当前会话。 */
  observe(sessionId: string, events: ReasoningTranslationEvent[], notify: boolean = true): boolean {
    if (!sessionId || sessionId !== this.session) return false;
    let changed = false;
    for (const event of events) {
      if (this.records.apply(event)) changed = true;
    }
    if (changed && notify) this.onChange();
    return changed;
  }

  /**
   * 展开中的思考行视图。插件未启用/缺失时返回 undefined，调用方只显示原文，
   * 不渲染失效的翻译按钮。
   */
  viewFor(sessionId: string, key: string, source: string): ReasoningTranslationView | undefined {
    if (!this.enabled || !sessionId || sessionId !== this.session) return undefined;
    const text = typeof source === 'string' ? source : '';
    if (!text) return undefined;
    this.syncLanguage(false);
    const row = this.ensureRow(key, text);
    const composed = composeFragments(row.fragments, (fragment: string): string | undefined => row.values.get(fragment));
    return {
      text: composed.text,
      translated: composed.translated,
      total: composed.total,
      view: row.view,
      pending: row.pending,
      failed: row.failed,
      ready: composed.translated > 0,
    };
  }

  /** 展开思考行：首次展开时才检查插件能力，有缓存译文立即复用，只翻译缺失片段。 */
  async expand(sessionId: string, key: string, source: string): Promise<void> {
    if (!sessionId || sessionId !== this.session) return;
    const text = typeof source === 'string' ? source : '';
    if (!text) return;
    this.syncLanguage(true);
    const row = this.ensureRow(key, text);
    if (row.pending) return;
    if (!(await this.ensureLimits(false))) return;
    if (!this.isCurrent(-1, sessionId, key, row)) return;
    if (row.failed && row.requested) return;
    await this.translateRow(key, row);
  }

  /** 用户在失败提示上点重试：强制核对最新 Host 偏好后重试缺失片段。 */
  async retry(sessionId: string, key: string, source: string): Promise<void> {
    if (!sessionId || sessionId !== this.session) return;
    const text = typeof source === 'string' ? source : '';
    if (!text) return;
    this.syncLanguage(true);
    const row = this.ensureRow(key, text);
    row.failed = false;
    this.onChange();
    if (!(await this.ensureLimits(true))) return;
    if (!this.isCurrent(-1, sessionId, key, row)) return;
    await this.translateRow(key, row);
  }

  /** 原文/译文切换只改显示视图，不重新请求。 */
  toggle(key: string): void {
    const row = this.rows.get(key);
    if (row === undefined) return;
    row.view = row.view === 'original' ? 'translated' : 'original';
    this.onChange();
  }

  private notify(): void {
    this.onChange();
  }

  private uiLanguage(): string {
    try {
      const value = this.language();
      return typeof value === 'string' && value ? value : 'zh';
    } catch (_error) {
      return 'zh';
    }
  }

  private targetLanguage(): string {
    const preference = this.preferences === undefined ? '' : this.preferences.targetLanguage;
    if (!preference || preference === 'auto') return this.uiLanguage();
    return preference;
  }

  /**
   * 目标语言为 auto 时跟随界面语言。界面语言在 Host 偏好不变的情况下也会
   * 变化，此时旧译文与在途请求必须一起失效，不能把上一语言的译文留在行里。
   */
  private syncLanguage(notify: boolean): void {
    const language = this.targetLanguage();
    if (language === this.rowLanguage) return;
    this.rowLanguage = language;
    if (this.rows.size === 0 && this.pending.size === 0) return;
    this.requestGeneration++;
    this.pending.clear();
    for (const row of this.rows.values()) {
      row.fragments = splitReasoning(row.source, false, this.maxTextChars);
      row.values.clear();
      row.pending = false;
      row.failed = false;
      row.requested = false;
      this.seedRow(row);
    }
    if (notify) this.notify();
  }

  private ensureRow(key: string, source: string): ReasoningRow {
    const normalizedKey = typeof key === 'string' ? key : '';
    const existing = this.rows.get(normalizedKey);
    if (existing !== undefined && existing.source === source) {
      this.seedRow(existing);
      return existing;
    }
    const row: ReasoningRow = {
      source: source,
      fragments: splitReasoning(source, false, this.maxTextChars),
      values: new Map<string, string>(),
      view: 'translated',
      pending: false,
      failed: false,
      requested: false,
    };
    this.seedRow(row);
    this.rows.delete(normalizedKey);
    this.rows.set(normalizedKey, row);
    while (this.rows.size > MAX_ROWS) {
      const oldest = Array.from(this.rows.keys())[0];
      if (oldest === undefined) break;
      this.rows.delete(oldest);
    }
    return row;
  }

  private seedRow(row: ReasoningRow): void {
    // 只用实际目标语言（auto 时即界面语言）复用；偏好从日语切回中文时不能
    // 让语言无关的最新记录把日语译文塞进中文行。
    const language = this.targetLanguage();
    for (const fragment of row.fragments) {
      if (!fragment.complete || fragment.text.trim() === '' || row.values.has(fragment.text)) continue;
      const hit = this.records.lookup(fragment.text, language);
      if (typeof hit === 'string' && hit) row.values.set(fragment.text, hit);
    }
  }

  private isCurrent(token: number, sessionId: string, key: string, row: ReasoningRow): boolean {
    if (this.session !== sessionId || this.rows.get(key) !== row) return false;
    return token < 0 || token === this.requestGeneration;
  }

  private async ensureLimits(force: boolean): Promise<boolean> {
    const ttl = this.enabled ? LIMITS_TTL_MS : MISSING_LIMITS_TTL_MS;
    if (!force && this.known && Date.now() - this.limitsAt < ttl) return this.enabled;
    if (this.limitsPromise !== undefined) return this.limitsPromise;
    const token = this.requestGeneration;
    const task = this.loadLimitsSnapshot(token);
    this.limitsPromise = task;
    try {
      return await task;
    } finally {
      if (this.limitsPromise === task) this.limitsPromise = undefined;
    }
  }

  private async loadLimitsSnapshot(token: number): Promise<boolean> {
    let next = false;
    try {
      const value = await this.loadLimits();
      // A session/connection switch (or another preference refresh) won the race:
      // keep the current state and never apply the stale snapshot.
      if (token !== this.requestGeneration) return this.enabled;
      const preferences = value === undefined || value === null ? undefined : value.preferences;
      if (!preferences || typeof preferences.provider !== 'string' ||
        typeof preferences.targetLanguage !== 'string') {
        throw new Error('invalid translation snapshot');
      }
      const limit = value === undefined || value === null ? Number.NaN : Number(value.maxTextChars);
      const nextLimit = Number.isSafeInteger(limit) && limit >= 2 ? limit : DEFAULT_MAX_TEXT_CHARS;
      const previous = this.preferences;
      const changed = previous === undefined || previous.provider !== preferences.provider ||
        previous.targetLanguage !== preferences.targetLanguage;
      const resized = nextLimit !== this.maxTextChars;
      this.maxTextChars = nextLimit;
      this.preferences = { provider: preferences.provider, targetLanguage: preferences.targetLanguage };
      if (changed || resized) {
        // 缓存片段、已有译文和在途请求都基于旧限制/语言，全部重算。
        this.requestGeneration++;
        this.pending.clear();
        this.rowLanguage = this.targetLanguage();
        for (const row of this.rows.values()) {
          row.fragments = splitReasoning(row.source, false, nextLimit);
          row.values.clear();
          row.pending = false;
          row.failed = false;
          row.requested = false;
          this.seedRow(row);
        }
      }
      next = true;
    } catch (_error) {
      if (token !== this.requestGeneration) return this.enabled;
      next = false;
    }
    const wasEnabled = this.enabled;
    // 可选插件被移除后，所有旧译文/按钮一起撤下，只留原文。
    if (!next) this.rows.clear();
    this.enabled = next;
    this.known = true;
    this.limitsAt = Date.now();
    if (next || wasEnabled) this.notify();
    return next;
  }

  private async translateRow(key: string, row: ReasoningRow): Promise<void> {
    // ensureLimits 期间界面语言也可能变化；请求语言必须与当前行缓存一致。
    this.syncLanguage(true);
    const session = this.session;
    const token = this.requestGeneration;
    if (!session || row.pending || this.pending.has(key)) return;
    this.pending.add(key);
    try {
      if (!(await this.ensureLimits(false))) return;
      if (!this.isCurrent(token, session, key, row)) return;
      const missing = (fragment: ReasoningFragment): boolean =>
        fragment.complete && fragment.text.trim() !== '' && !row.values.has(fragment.text);
      if (!row.fragments.some(missing)) return;
      const language = this.targetLanguage();
      const provider = this.preferences === undefined ? '' : safeText(this.preferences.provider);
      row.pending = true;
      row.failed = false;
      row.requested = true;
      this.notify();
      for (const fragment of row.fragments) {
        if (!missing(fragment)) continue;
        if (!this.isCurrent(token, session, key, row)) return;
        const request: ReasoningTranslateRequest = {
          text: fragment.text,
          targetLanguage: language,
          sessionId: session,
        };
        if (provider) request.provider = provider;
        const translated = await this.translate(request);
        if (!this.isCurrent(token, session, key, row)) return;
        if (typeof translated !== 'string' || !translated) throw new Error('empty translation');
        row.values.set(fragment.text, translated);
        this.records.remember(fragment.text, translated, language, provider);
        this.notify();
      }
    } catch (error) {
      if (!this.isCurrent(token, session, key, row)) return;
      const failure = error as FailureFacts;
      if (failure !== undefined && failure.message === 'AUTH') return;
      row.failed = true;
      // A rejected request usually means the Host preferences moved on.
      if (failure !== undefined && (failure.rpcRejected === true || failure.rejected === true)) this.known = false;
      this.notify();
    } finally {
      if (this.requestGeneration === token) this.pending.delete(key);
      if (this.isCurrent(token, session, key, row) && row.pending) {
        row.pending = false;
        this.notify();
      }
    }
  }
}
