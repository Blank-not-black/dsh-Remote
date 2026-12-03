export type SessionSort = 'time' | 'workspace';

export interface CatalogSession {
  sessionId: string;
  workspaceId?: string;
  cwd?: string;
  updatedAt?: number;
  createdAt?: number;
}

export interface CatalogWorkspace {
  workspaceId: string;
  title?: string;
  path?: string;
  sessionIds?: string[];
}

export interface SessionGroup {
  key: string;
  title: string;
  ids: string[];
}

export function sessionIds(value?: string[]): string[] | undefined {
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !id)) return undefined;
  return Array.from(new Set(value));
}

export function sessionTime(value?: number): number {
  const time = Number(value);
  return Number.isFinite(time) && time > 0 ? time : 0;
}

function label(value?: string): string {
  return typeof value === 'string' ? value.trim() : '';
}

function pathKey(path?: string): string {
  const clean = label(path).replace(/\\/g, '/');
  const normalized = clean.replace(/\/+$/, '') || (clean ? '/' : '');
  return /^[a-z]:|^\/\//i.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function catalogWorkspace(workspaces: CatalogWorkspace[]): (session: CatalogSession) => CatalogWorkspace | undefined {
  const byId = new Map<string, CatalogWorkspace>();
  const bySession = new Map<string, CatalogWorkspace>();
  const paths = new Map<string, string>();
  for (const workspace of workspaces) {
    byId.set(workspace.workspaceId, workspace);
    for (const id of Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []) {
      if (!bySession.has(id)) bySession.set(id, workspace);
    }
    const path = pathKey(workspace.path);
    if (path) paths.set(workspace.workspaceId, path);
  }
  return (session: CatalogSession): CatalogWorkspace | undefined => {
    const assigned = byId.get(session.workspaceId ?? '') ?? bySession.get(session.sessionId);
    if (assigned) return assigned;
    const cwd = pathKey(session.cwd);
    let workspaceId = '';
    let longest = 0;
    paths.forEach((path, id) => {
      if (path.length > longest && (cwd === path || cwd.startsWith(path === '/' ? path : path + '/'))) {
        workspaceId = id;
        longest = path.length;
      }
    });
    return byId.get(workspaceId);
  };
}

export function arrangeSessions(sessions: CatalogSession[], workspaces: CatalogWorkspace[], pinnedIds: string[],
  activity: Map<string, number>, sort: SessionSort): SessionGroup[] {
  const pinned = new Set(pinnedIds);
  const groups = new Map<string, SessionGroup>();
  const pinnedGroup: SessionGroup = { key: 'pinned', title: '已置顶', ids: [] };
  const other: SessionGroup = { key: 'other', title: '未分组', ids: [] };
  const ordered = sessions.slice().sort((a, b) => {
    const pinOrder = Number(pinned.has(b.sessionId)) - Number(pinned.has(a.sessionId));
    const aTime = Math.max(sessionTime(a.updatedAt), sessionTime(a.createdAt), activity.get(a.sessionId) ?? 0);
    const bTime = Math.max(sessionTime(b.updatedAt), sessionTime(b.createdAt), activity.get(b.sessionId) ?? 0);
    return pinOrder || bTime - aTime;
  });
  if (sort === 'time') return [{ key: 'time', title: '', ids: ordered.map(session => session.sessionId) }];
  const workspaceFor = catalogWorkspace(workspaces);
  for (const workspace of workspaces) {
    groups.set(workspace.workspaceId, { key: 'workspace:' + workspace.workspaceId,
      title: label(workspace.title) || label(workspace.path) || '未命名工作区', ids: [] });
  }
  for (const session of ordered) {
    if (pinned.has(session.sessionId)) {
      pinnedGroup.ids.push(session.sessionId);
      continue;
    }
    const workspaceId = workspaceFor(session)?.workspaceId ?? '';
    (groups.get(workspaceId) ?? other).ids.push(session.sessionId);
  }
  for (const workspace of workspaces) {
    const group = groups.get(workspace.workspaceId);
    if (!group?.ids.length || !workspace.sessionIds?.length) continue;
    const members = new Set(group.ids);
    const registered = workspace.sessionIds.filter(id => members.delete(id));
    group.ids = registered.concat(Array.from(members));
  }
  return [pinnedGroup, ...Array.from(groups.values()), other].filter(group => group.ids.length > 0);
}
