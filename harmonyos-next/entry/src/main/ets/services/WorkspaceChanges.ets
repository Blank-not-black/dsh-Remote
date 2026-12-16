import type { CatalogWorkspace } from './SessionCatalog';

export type WorkspaceAction = 'create' | 'rename' | 'remove' | 'workspace-order' | 'session-order';

export interface WorkspaceIntent {
  action: WorkspaceAction;
  workspaceId?: string;
  sessionId?: string;
  value?: string;
  direction?: number;
  previousTitle?: string;
  previousMembers?: string[];
}

export interface WorkspaceChange {
  action: WorkspaceAction;
  workspaceId?: string;
  sessionId?: string;
  value?: string;
  before?: string;
}

export interface WorkspaceWrite {
  change: WorkspaceChange;
  phase: 'sending' | 'unknown';
  receiptId?: string;
  createdId?: string;
  checked?: boolean;
}

interface MoveTarget {
  before?: string;
}

export interface WorkspacePlan {
  change?: WorkspaceChange;
  feedback?: string;
}

function moveTarget(ids: string[], id: string, direction?: number): MoveTarget | undefined {
  const index = ids.indexOf(id);
  if (index < 0 || (direction !== -1 && direction !== 1) || index + direction < 0 || index + direction >= ids.length) {
    return undefined;
  }
  return { before: direction < 0 ? ids[index - 1] : ids[index + 2] };
}

function absolutePath(value: string): boolean {
  return value.length <= 4096 && !/[\x00-\x1f]/.test(value) &&
    (value.startsWith('/') || /^[a-z]:[\\/]/i.test(value) || /^\\\\[^\\]+\\[^\\]+/.test(value));
}

function directoryKey(value: string): string {
  return /^[a-z]:[\\/]|^\\\\|^\/\//i.test(value) ?
    value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : value.replace(/\/+$/, '') || '/';
}

function sameNames(left?: string[], right?: string[]): boolean {
  const ids = new Set(left ?? []);
  return ids.size === (right?.length ?? 0) && (right ?? []).every(id => ids.has(id));
}

export function planWorkspace(items: CatalogWorkspace[], intent: WorkspaceIntent): WorkspacePlan {
  const value = intent.value?.trim() ?? '';
  if (intent.action === 'create') {
    return absolutePath(value) ? { change: { action: 'create', value: value } } : { feedback: '请输入主机上的绝对目录路径。' };
  }
  const workspace = items.find(row => row.workspaceId === intent.workspaceId);
  if (!workspace) return { feedback: '该工作区已不存在。' };
  const id = workspace.workspaceId;
  if (intent.action === 'rename') {
    if (!value || value.length > 160 || /[\x00-\x1f]/.test(value)) return { feedback: '请输入 1 到 160 个字符的名称。' };
    if (value === (workspace.title ?? '')) return { feedback: '工作区已经使用此名称。' };
    if ((workspace.title ?? '') !== (intent.previousTitle ?? '')) return { feedback: '名称已在主机变更，请重新打开编辑。' };
    if (items.some(item => item.workspaceId !== id && item.title === value)) return { feedback: '已有同名工作区。' };
    return { change: { action: 'rename', workspaceId: id, value: value } };
  }
  if (intent.action === 'remove') {
    if (!sameNames(intent.previousMembers, workspace.sessionIds)) return { feedback: '工作区的会话已变化，请重新核对。' };
    return { change: { action: 'remove', workspaceId: id } };
  }
  const workspaceOrder = intent.action === 'workspace-order';
  const movedId = workspaceOrder ? id : intent.sessionId ?? '';
  const order = workspaceOrder ? items.map(row => row.workspaceId) : workspace.sessionIds ?? [];
  const target = moveTarget(order, movedId, intent.direction);
  return target ? { change: { action: intent.action, workspaceId: id, sessionId: intent.sessionId, before: target.before } } :
    { feedback: '该条目当前无法向此方向移动。' };
}

function movedBefore(ids: string[], id: string, before?: string): boolean {
  const index = ids.indexOf(id);
  return index >= 0 && (before === undefined ? index === ids.length - 1 : ids[index + 1] === before);
}

export function workspaceConfirmed(items: CatalogWorkspace[], change: WorkspaceChange, createdId?: string): boolean {
  const workspace = items.find(row => row.workspaceId === change.workspaceId);
  switch (change.action) {
    case 'create':
      return items.some(row => createdId ? row.workspaceId === createdId :
        !!row.path && !!change.value && directoryKey(row.path) === directoryKey(change.value));
    case 'rename':
      return !!workspace && workspace.title === change.value;
    case 'remove':
      return !workspace;
    case 'workspace-order':
      return movedBefore(items.map(row => row.workspaceId), change.workspaceId ?? '', change.before);
    case 'session-order':
      return !!workspace && movedBefore(workspace.sessionIds ?? [], change.sessionId ?? '', change.before);
  }
}
