import type { CatalogSession, CatalogWorkspace } from './SessionCatalog';

export const SEARCH_QUERY_LIMIT = 500;
export const SEARCH_OLDER_PAGES = 4;
export const UNGROUPED_SEARCH = 'ungrouped';
const SNIPPET_LIMIT = 240;
const HOST_RESULTS_LIMIT = 20;

export interface SearchHit {
  sessionId: string;
  snippet?: string;
}

export interface SearchReply {
  items: SearchHit[];
  hasMore: boolean;
}

export interface SearchCatalogEntry extends CatalogSession {
  title: string;
  blank?: boolean;
  origin?: string;
}

export interface SearchFilter {
  workspace: string;
  includeArchived: boolean;
}

export interface SearchResult {
  sessionId: string;
  title: string;
  workspaceName: string;
  archived: boolean;
  contentHit: boolean;
  titleHit: boolean;
  idHit: boolean;
  snippet: string;
}

export type SearchStatus = 'ready' | 'unavailable' | 'denied' | 'failed';

export interface SearchRecord {
  query: string;
  status: SearchStatus;
  reply?: SearchReply;
  message?: string;
}

export interface SearchMemory {
  draft: string;
  workspace: string;
  includeArchived: boolean;
  record?: SearchRecord;
}

export interface SearchableMessage {
  seq: number;
  text: string;
}

export function searchQueryError(value: string): string {
  if (!value.trim()) return '请输入搜索关键词。';
  if (value.includes('\0')) return '关键词不能包含空字符。';
  if (value.trim().length > SEARCH_QUERY_LIMIT) return '关键词最多 500 个字符。';
  return '';
}

export function readSearchReply(value?: SearchReply): SearchReply | undefined {
  if (!value || !Array.isArray(value.items) || value.items.some(item =>
    typeof item?.sessionId !== 'string' || !item.sessionId.trim() || item.sessionId.includes('\0'))) return undefined;
  const rows = value.items.slice(0, HOST_RESULTS_LIMIT).map((item): SearchHit => {
    const points = Array.from(typeof item.snippet === 'string' ? item.snippet : '');
    const snippet = points.length > SNIPPET_LIMIT ? points.slice(0, SNIPPET_LIMIT).join('') + '…' : points.join('');
    return { sessionId: item.sessionId, snippet: snippet };
  });
  return { items: rows, hasMore: value.hasMore === true || value.items.length > HOST_RESULTS_LIMIT };
}

export function searchFailure(query: string, code?: string, status: number = 0, detail?: string): SearchRecord {
  const name = code?.toLowerCase() ?? '';
  if (name === 'session/search-disabled' ||
    (name === 'gateway/internal' && /session search is disabled:/i.test(detail ?? ''))) {
    return { query: query, status: 'unavailable', message: '主机未启用正文搜索。' };
  }
  if (status === 401 || status === 403 || ['auth', 'unauthorized', 'permission-denied', 'host-state/access-denied'].includes(name)) {
    return { query: query, status: 'denied', message: '当前设备无权搜索，或登录已失效。' };
  }
  if ([404, 405, 501].includes(status) || ['method-unavailable', 'not-found', 'unsupported-method',
    'unsupported_endpoint', 'no-generated-rpc-adapter', 'upstream-incompatible', 'gateway/not-found'].includes(name)) {
    return { query: query, status: 'unavailable', message: '当前主机版本不支持正文搜索。' };
  }
  return { query: query, status: 'failed', message: '未能读取主机搜索结果，请重试。' };
}

export function mergeSearch(record: SearchRecord, catalog: SearchCatalogEntry[], archivedIds: string[],
  filter: SearchFilter, workspaceFor: (session: CatalogSession) => CatalogWorkspace | undefined): SearchResult[] {
  if (record.status !== 'ready' && record.status !== 'unavailable') return [];
  const archived = new Set(archivedIds);
  const sessions = new Map<string, SearchCatalogEntry>();
  const matches = new Map<string, SearchResult>();
  const query = record.query.toLowerCase();
  catalog.forEach(session => sessions.set(session.sessionId, session));

  const add = (id: string, session: SearchCatalogEntry | undefined, contentHit: boolean, snippet: string): void => {
    if (matches.has(id) || (!filter.includeArchived && archived.has(id))) return;
    const workspace = session ? workspaceFor(session) : undefined;
    const workspaceKey = workspace ? 'workspace:' + workspace.workspaceId : UNGROUPED_SEARCH;
    if (filter.workspace && (!session || filter.workspace !== workspaceKey)) return;
    const titleHit = !!session?.title.toLowerCase().includes(query);
    const idHit = id.toLowerCase().includes(query);
    if (!contentHit && !titleHit && !idHit) return;
    matches.set(id, { sessionId: id, title: session?.title || '未命名会话',
      workspaceName: workspace?.title?.trim() || workspace?.path || '', archived: archived.has(id),
      contentHit: contentHit, titleHit: titleHit, idHit: idHit, snippet: snippet });
  };

  if (record.status === 'ready') {
    record.reply?.items.forEach(hit => add(hit.sessionId, sessions.get(hit.sessionId), true, hit.snippet ?? ''));
  }
  catalog.forEach(session => {
    if (!session.blank && session.origin !== 'subagent') add(session.sessionId, session, false, '');
  });
  return Array.from(matches.values());
}

function comparable(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function searchSnippetSeq(rows: SearchableMessage[], snippet: string): number | undefined {
  const needle = comparable(snippet).replace(/^(?:…|\.\.\.)\s*|\s*(?:…|\.\.\.)$/g, '').trim();
  if (!needle) return undefined;
  for (let index = rows.length - 1; index >= 0; index--) {
    if (comparable(rows[index].text).includes(needle)) return rows[index].seq;
  }
  return undefined;
}
