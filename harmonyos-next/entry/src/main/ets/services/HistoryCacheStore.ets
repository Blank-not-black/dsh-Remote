import { common } from '@kit.AbilityKit';
import { fileIo } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { HISTORY_CACHE_DIR } from './CacheUsageFormat';
import type { CacheUsageTotals } from './CacheUsageFormat';
import type { Connection } from './ConnectionStore';
import type { HistoryEntry, HistoryPage, SessionEvent } from './Gateway';
import type { HistoryCacheEntry, HistoryCacheEvent, HistoryCacheIndex, HistoryCacheRawEvent,
  HistoryCacheRecord } from './HistoryCache';
import { HISTORY_CACHE_INDEX_FILE, HISTORY_CACHE_INDEX_LIMIT, HISTORY_CACHE_MAX_SESSION_BYTES,
  HISTORY_CACHE_SCHEMA, compactHistory, historyCacheFile, historyCacheScope, mergeHistory, pruneHistoryIndex,
  readHistoryCacheIndex, readHistoryCacheRecord, serializeHistoryCacheIndex, trimHistory, utf8Length } from './HistoryCache';

const WRITE_DELAY_MS: number = 1200;

/**
 * File-backed cache for the most recent conversation events of one connection.
 *
 * - Directory: `<filesDir>/history-cache` (private, not the OS-purgeable cache dir).
 * - One JSON record per connection identity + session, plus one `index.json`.
 * - `load()` is synchronous so `openSession` can paint before the host answers.
 * - `remember()` merges the host page and schedules one throttled write.
 * - The token is only hashed into the scope; it is never written to disk.
 *
 * Every file error is swallowed: a cache must never break the conversation.
 */
export class HistoryCacheStore {
  private readonly directory: string;
  private scope: string = '';
  private hostId: string = '';
  private entries: HistoryCacheEntry[] | undefined = undefined;
  private readonly records: Map<string, HistoryCacheRecord> = new Map<string, HistoryCacheRecord>();
  private readonly pending: Map<string, HistoryCacheRecord> = new Map<string, HistoryCacheRecord>();
  private indexDirty: boolean = false;
  private timer: number = -1;
  private ready: boolean = false;
  private clearRevision: number = 0;

  constructor(context: common.UIAbilityContext) {
    this.directory = context.filesDir + '/' + HISTORY_CACHE_DIR;
  }

  get revision(): number {
    return this.clearRevision;
  }

  /** Bind the cache namespace to a connection identity (`address + token`). */
  attach(connection: Connection | undefined, hostId: string): void {
    this.flush();
    this.scope = connection === undefined ? '' : historyCacheScope(connection.address, connection.token);
    this.hostId = this.scope && typeof hostId === 'string' ? hostId : '';
    this.entries = undefined;
    this.records.clear();
    this.indexDirty = false;
    this.currentEntries();
    this.removeOrphans();
  }

  detach(): void {
    this.attach(undefined, '');
  }

  /**
   * Synchronous cache read for the first paint.
   * Returns a `HistoryPage` shaped value so the caller can reuse `applyHistory`.
   */
  load(sessionId: string): HistoryPage | undefined {
    const record = this.readRecord(sessionId);
    if (!record || !record.events.length) return undefined;
    const events: HistoryEntry[] = [];
    for (const event of record.events) events.push({ event: event as Object as SessionEvent });
    this.touch(sessionId);
    const page: HistoryPage = { events: events, hasMore: record.hasMore };
    return page;
  }

  /**
   * Merge a fresh host page into the cached tail and schedule a write.
   * Called after the host page has already been applied to the UI.
   */
  remember(sessionId: string, events: HistoryEntry[], hasMore: boolean): void {
    if (!this.scope || !Array.isArray(events) || !events.length) return;
    const raw: HistoryCacheRawEvent[] = [];
    for (const entry of events) raw.push(entry.event as HistoryCacheRawEvent);
    const fresh: HistoryCacheEvent[] = compactHistory(raw);
    if (!fresh.length) return;
    const existing = this.readRecord(sessionId);
    const merged = mergeHistory(existing === undefined ? [] : existing.events, fresh);
    const trimmed = trimHistory(merged.events);
    if (!trimmed.events.length) return;
    if (existing !== undefined && !merged.changed && existing.hasMore === hasMore && trimmed.dropped === 0) {
      return;
    }
    const record: HistoryCacheRecord = {
      schema: HISTORY_CACHE_SCHEMA,
      scope: this.scope,
      sessionId: sessionId,
      hostId: this.hostId,
      updatedAt: Date.now(),
      minSeq: trimmed.minSeq,
      maxSeq: trimmed.maxSeq,
      hasMore: hasMore || trimmed.dropped > 0,
      events: trimmed.events,
    };
    this.records.set(this.key(sessionId), record);
    this.pending.set(this.key(sessionId), record);
    this.scheduleFlush();
  }

  /** Write everything pending now (leaving a session, disconnecting, page exit). */
  flush(): void {
    if (this.timer !== -1) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
    const records: HistoryCacheRecord[] = Array.from(this.pending.values());
    this.pending.clear();
    for (const record of records) {
      try {
        this.writeRecord(record);
      } catch (error) {
        this.records.delete(this.key(record.sessionId));
      }
    }
    if (this.indexDirty) {
      this.indexDirty = false;
      try {
        this.writeIndex();
      } catch (error) {
        // The index is rebuilt from records on the next write.
      }
    }
  }

  /** Remove every cached session of one saved host (address/token changes included). */
  forgetHost(hostId: string): void {
    if (typeof hostId !== 'string' || !hostId) return;
    const entries = this.currentEntries();
    const keep: HistoryCacheEntry[] = [];
    let removed = false;
    for (const entry of entries) {
      if (entry.hostId === hostId) {
        this.removeFile(entry.file);
        if (entry.scope === this.scope) {
          this.records.delete(this.key(entry.sessionId));
          this.pending.delete(this.key(entry.sessionId));
        }
        removed = true;
      } else {
        keep.push(entry);
      }
    }
    if (!removed) return;
    this.records.forEach((record: HistoryCacheRecord, key: string) => {
      if (record.hostId === hostId) this.records.delete(key);
    });
    this.pending.forEach((record: HistoryCacheRecord, key: string) => {
      if (record.hostId === hostId) this.pending.delete(key);
    });
    this.entries = keep;
    this.indexDirty = false;
    try {
      this.writeIndex();
    } catch (error) {
      // Removing the host already succeeded; the index will be pruned on the next write.
    }
  }

  /** Drop every host's saved history and cancel writes queued before this clear. */
  clear(): CacheUsageTotals {
    this.clearRevision++;
    const pendingFiles = this.pendingFiles();
    if (this.timer !== -1) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
    this.records.clear();
    this.pending.clear();
    this.entries = [];
    this.indexDirty = false;
    return this.measureFiles(pendingFiles, true);
  }

  usage(): CacheUsageTotals {
    return this.measureFiles(this.pendingFiles(), false);
  }

  private pendingFiles(): Set<string> {
    const files: Set<string> = new Set<string>();
    this.pending.forEach((record: HistoryCacheRecord) => {
      const file = historyCacheFile(record.scope, record.sessionId);
      if (file) files.add(file);
    });
    return files;
  }

  private measureFiles(pendingFiles: Set<string>, remove: boolean): CacheUsageTotals {
    let bytes = 0;
    let entries = 0;
    if (fileIo.accessSync(this.directory)) {
      for (const name of fileIo.listFileSync(this.directory)) {
        if (!name.endsWith('.json') && !name.endsWith('.pending')) continue;
        const path = this.directory + '/' + name;
        const stat = fileIo.statSync(path);
        if (!stat.isFile()) continue;
        if (remove) fileIo.unlinkSync(path);
        bytes += stat.size;
        entries++;
        pendingFiles.delete(name);
      }
    }
    return { entries: entries + pendingFiles.size, bytes: bytes };
  }

  private key(sessionId: string): string {
    return this.scope + '\n' + sessionId;
  }

  private scheduleFlush(): void {
    if (this.timer !== -1) return;
    this.timer = setTimeout(() => {
      this.timer = -1;
      this.flush();
    }, WRITE_DELAY_MS);
  }

  private touch(sessionId: string): void {
    for (const entry of this.currentEntries()) {
      if (entry.scope === this.scope && entry.sessionId === sessionId) {
        entry.usedAt = Date.now();
        this.indexDirty = true;
        this.scheduleFlush();
        return;
      }
    }
  }

  private readRecord(sessionId: string): HistoryCacheRecord | undefined {
    if (!this.scope || typeof sessionId !== 'string' || !sessionId) return undefined;
    const key = this.key(sessionId);
    const cached = this.records.get(key);
    if (cached !== undefined) return cached;
    let file = '';
    for (const entry of this.currentEntries()) {
      if (entry.scope === this.scope && entry.sessionId === sessionId) {
        file = entry.file;
        break;
      }
    }
    if (!file) return undefined;
    const text = this.readText(this.directory + '/' + file, HISTORY_CACHE_MAX_SESSION_BYTES * 2);
    if (!text) return undefined;
    const record = readHistoryCacheRecord(text, this.scope, sessionId);
    if (!record) return undefined;
    this.records.set(key, record);
    return record;
  }

  private currentEntries(): HistoryCacheEntry[] {
    if (this.entries === undefined) this.entries = this.readIndex();
    return this.entries;
  }

  private readIndex(): HistoryCacheEntry[] {
    const text = this.readText(this.directory + '/' + HISTORY_CACHE_INDEX_FILE, HISTORY_CACHE_INDEX_LIMIT);
    const parsed = text ? readHistoryCacheIndex(text, Date.now()) : [];
    const entries: HistoryCacheEntry[] = [];
    for (const entry of parsed) {
      if (this.fileExists(entry.file)) entries.push(entry);
    }
    return entries;
  }

  private fileExists(name: string): boolean {
    try {
      return fileIo.accessSync(this.directory + '/' + name);
    } catch (error) {
      return false;
    }
  }

  /**
   * Drop record files that the index no longer references (expired sessions, a
   * crash between record and index writes, or an unreadable index). Only runs on
   * `attach`, after pending writes are flushed, so it can never delete a fresh one.
   */
  private removeOrphans(): void {
    const entries = this.currentEntries();
    try {
      this.ensureDirectory();
      const known: Set<string> = new Set<string>();
      for (const entry of entries) known.add(entry.file);
      for (const name of fileIo.listFileSync(this.directory)) {
        if (name === HISTORY_CACHE_INDEX_FILE) continue;
        if (name.endsWith('.pending')) {
          try {
            fileIo.unlinkSync(this.directory + '/' + name);
          } catch (error) {
            // A concurrent write may have renamed it already.
          }
          continue;
        }
        if (!name.endsWith('.json')) continue;
        if (!known.has(name)) this.removeFile(name);
      }
    } catch (error) {
      // An unreadable directory behaves like an empty cache.
    }
  }

  private writeIndex(): void {
    const entries = this.currentEntries();
    const index: HistoryCacheIndex = { schema: HISTORY_CACHE_SCHEMA, entries: entries };
    this.ensureDirectory();
    this.writeText(this.directory + '/' + HISTORY_CACHE_INDEX_FILE, serializeHistoryCacheIndex(index));
  }

  private writeRecord(record: HistoryCacheRecord): void {
    const file = historyCacheFile(record.scope, record.sessionId);
    if (!file) return;
    let text = '';
    try {
      text = JSON.stringify(record);
    } catch (error) {
      return;
    }
    const bytes = utf8Length(text);
    if (bytes > HISTORY_CACHE_MAX_SESSION_BYTES * 2) return;
    this.ensureDirectory();
    this.writeText(this.directory + '/' + file, text);
    const entries = this.currentEntries().slice();
    const entry: HistoryCacheEntry = {
      scope: record.scope,
      sessionId: record.sessionId,
      hostId: record.hostId,
      file: file,
      bytes: bytes,
      updatedAt: record.updatedAt,
      usedAt: Date.now(),
      minSeq: record.minSeq,
      maxSeq: record.maxSeq,
      hasMore: record.hasMore,
    };
    let replaced = false;
    for (let index = 0; index < entries.length; index++) {
      if (entries[index].scope === record.scope && entries[index].sessionId === record.sessionId) {
        entries[index] = entry;
        replaced = true;
        break;
      }
    }
    if (!replaced) entries.push(entry);
    const pruned = pruneHistoryIndex(entries, file, Date.now());
    for (const dropped of pruned.drop) {
      if (dropped.file === file) continue;
      this.removeFile(dropped.file);
      if (dropped.scope === this.scope) this.records.delete(this.key(dropped.sessionId));
    }
    this.entries = pruned.keep;
    this.indexDirty = false;
    this.writeIndex();
  }

  private ensureDirectory(): void {
    if (this.ready) return;
    try {
      fileIo.mkdirSync(this.directory);
    } catch (error) {
      // Already created, or the sandbox refused it; writes below decide.
    }
    this.ready = true;
  }

  private readText(path: string, limit: number): string {
    try {
      const stat = fileIo.statSync(path);
      if (stat.size <= 0 || stat.size > limit) return '';
      return fileIo.readTextSync(path);
    } catch (error) {
      return '';
    }
  }

  private writeText(path: string, text: string): void {
    const pending = path + '.pending';
    const file = fileIo.openSync(pending,
      fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
    try {
      const bytes = new util.TextEncoder().encodeInto(text);
      if (fileIo.writeSync(file.fd, bytes.buffer as ArrayBuffer) !== bytes.byteLength) {
        throw new Error('历史缓存未完整写入。');
      }
      fileIo.fsyncSync(file.fd);
    } finally {
      fileIo.closeSync(file);
    }
    fileIo.renameSync(pending, path);
  }

  private removeFile(name: string): void {
    if (!name) return;
    const path = this.directory + '/' + name;
    for (const candidate of [path, path + '.pending']) {
      try {
        fileIo.unlinkSync(candidate);
      } catch (error) {
        // Already gone.
      }
    }
  }
}
