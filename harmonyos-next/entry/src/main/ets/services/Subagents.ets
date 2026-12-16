export type SubagentMode = 'one-shot' | 'continuable' | 'unknown';
export type SubagentActivity = 'running' | 'waiting' | 'inactive' | 'unknown';
export const MAX_SUBAGENT_DEPTH = 16;
const MAX_SUBAGENT_ROWS = 300;

interface WireSubagent {
  kind?: string;
  id?: string;
  name?: string;
  label?: string;
  mode?: string;
  activity?: string;
  completed?: boolean;
  hasChildren?: boolean;
  durationMs?: number;
  reason?: string;
}

export interface WireSubagentCatalog {
  entries: WireSubagent[];
  parentAvailable?: boolean;
}

export interface SubagentEntry {
  key: string;
  id: string;
  label: string;
  mode: SubagentMode;
  activity: SubagentActivity;
  completed: boolean;
  expandable: boolean;
  durationMs?: number;
  issue?: string;
}

export interface SubagentCatalog {
  entries: SubagentEntry[];
  parentAvailable: boolean;
  limited: boolean;
}

export interface SubagentPathEntry {
  id: string;
  title: string;
  mode?: SubagentMode;
}

export interface SubagentStop {
  parentId: string;
  childId: string;
  phase: 'sending' | 'accepted' | 'unknown';
}

function validId(id?: string): boolean {
  return typeof id === 'string' && id.trim() === id && !!id && id.length <= 256 && !/[\x00-\x1f]/.test(id);
}

function text(value?: string): string {
  return typeof value === 'string' ? value.trim().slice(0, 300) : '';
}

export function readSubagentCatalog(reply: WireSubagentCatalog | undefined, ancestors: string[]): SubagentCatalog | undefined {
  if (!reply || !Array.isArray(reply.entries)) return undefined;
  const seen = new Set(ancestors);
  const entries = reply.entries.slice(0, MAX_SUBAGENT_ROWS).map((value, index): SubagentEntry => {
    const id = validId(value?.id) ? (value.id ?? '') : '';
    const mode = value?.mode;
    const activity = value?.activity;
    let issue = '';
    if (!id) issue = 'unavailable';
    else if (seen.has(id)) issue = 'cycle';
    else if (value.kind === 'diagnostic') issue = text(value.reason) || 'unavailable';
    else if (value.kind && value.kind !== 'child') issue = 'unsupported';
    else if (mode && mode !== 'one-shot' && mode !== 'continuable' && mode !== 'unknown') {
      issue = mode === 'external' ? 'external' : 'unsupported';
    }
    if (id) seen.add(id);
    return {
      key: issue ? 'issue:' + index + ':' + id : 'child:' + id,
      id: id,
      label: text(value?.label) || text(value?.name) || id || '异常条目',
      mode: mode === 'one-shot' || mode === 'continuable' ? mode : 'unknown',
      activity: activity === 'running' || activity === 'waiting' || activity === 'inactive' ? activity : 'unknown',
      completed: activity === 'inactive' && value?.completed === true,
      expandable: !issue && value?.hasChildren !== false,
      durationMs: typeof value?.durationMs === 'number' && Number.isFinite(value.durationMs) && value.durationMs >= 0 ?
        value.durationMs : undefined,
      issue: issue || undefined
    };
  });
  return { entries: entries, parentAvailable: reply.parentAvailable !== false, limited: reply.entries.length > entries.length };
}

export function subagentCanStop(catalog: SubagentCatalog | undefined, childId: string): boolean {
  const entry = catalog?.entries.find(item => item.id === childId && !item.issue);
  return !!catalog?.parentAvailable && entry?.mode === 'continuable' && entry.activity === 'running';
}

export function subagentStopped(catalog: SubagentCatalog, childId: string): boolean {
  return catalog.entries.some(item => item.id === childId && !item.issue && item.activity === 'inactive');
}
