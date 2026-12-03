export type GoalPhase = 'active' | 'paused' | 'blocked' | 'complete';
export type GoalAction = 'create' | 'edit' | 'pause' | 'resume' | 'complete' | 'clear';

export interface GoalRef {
  id: string;
  revision: number;
}

export interface SessionGoal extends GoalRef {
  objective: string;
  phase: GoalPhase;
  blockedReason?: string;
}

interface GoalValue {
  id?: string;
  revision?: number;
  objective?: string;
  phase?: string;
  blockedReason?: string;
}

export interface GoalWire extends GoalValue {
  goal?: GoalValue | null;
}

export interface GoalProjection {
  goal?: SessionGoal;
}

export interface GoalObservation {
  sessionId: string;
  seq?: number;
  projection: GoalProjection;
}

export interface GoalMutation {
  action: GoalAction;
  ref?: GoalRef;
  objective?: string;
}

export interface GoalWrite {
  sessionId: string;
  mutation: GoalMutation;
  state: 'sending' | 'checking' | 'unknown';
  operationId?: string;
  confirmedRef?: GoalRef;
  refreshed?: boolean;
}

export const GOAL_TEXT_LIMIT = 8000;

export function readGoalRef(value?: GoalValue): GoalRef | undefined {
  if (typeof value?.id !== 'string' || !value.id || value.id.length > 256 ||
    !Number.isSafeInteger(value.revision) || (value.revision ?? -1) < 0) return undefined;
  return { id: value.id, revision: value.revision ?? 0 };
}

export function readGoal(value?: GoalWire | null): GoalProjection | undefined {
  if (value === null || value?.goal === null) return {};
  const source = value?.goal ?? value;
  if (source?.phase === 'cleared') return {};
  const ref = readGoalRef(source);
  const phase = source?.phase;
  if (!ref || (phase !== 'active' && phase !== 'paused' && phase !== 'blocked' && phase !== 'complete') ||
    typeof source?.objective !== 'string') return undefined;
  return { goal: { id: ref.id, revision: ref.revision, phase: phase, objective: source.objective,
    blockedReason: typeof source.blockedReason === 'string' ? source.blockedReason : undefined } };
}

export function newerGoal(snapshot: GoalProjection | undefined, seq: number | undefined,
  event: GoalObservation | undefined): GoalProjection | undefined {
  if (!event) return snapshot;
  const current = snapshot?.goal;
  const live = event.projection.goal;
  if (current && live && current.id === live.id && current.revision > live.revision) return snapshot;
  if (snapshot && Number.isSafeInteger(seq) && Number.isSafeInteger(event.seq) && (seq ?? -1) > (event.seq ?? -1)) {
    return snapshot;
  }
  return event.projection;
}

export function canChangeGoal(projection: GoalProjection | undefined, mutation: GoalMutation): boolean {
  if (!projection) return false;
  const goal = projection.goal;
  const text = mutation.objective?.trim() ?? '';
  if (mutation.action === 'create') return !goal && !!text && text.length <= GOAL_TEXT_LIMIT;
  if (!goal || goal.id !== mutation.ref?.id || goal.revision !== mutation.ref.revision) return false;
  switch (mutation.action) {
    case 'edit': return goal.phase !== 'complete' && !!text && text !== goal.objective && text.length <= GOAL_TEXT_LIMIT;
    case 'pause': return goal.phase === 'active';
    case 'resume': return goal.phase === 'paused' || goal.phase === 'blocked';
    case 'complete': return goal.phase !== 'complete';
    case 'clear': return true;
  }
}

export function goalOutcomeMatches(projection: GoalProjection | undefined, mutation: GoalMutation,
  confirmedRef?: GoalRef): boolean {
  if (!projection) return false;
  const goal = projection.goal;
  if (mutation.action === 'clear') return !goal;
  if (!goal || (confirmedRef && (goal.id !== confirmedRef.id || goal.revision < confirmedRef.revision))) return false;
  if (mutation.action === 'create') return goal.objective === mutation.objective;
  if (goal.id !== mutation.ref?.id || goal.revision <= mutation.ref.revision) return false;
  switch (mutation.action) {
    case 'edit': return goal.objective === mutation.objective;
    case 'pause': return goal.phase === 'paused';
    case 'resume': return goal.phase === 'active';
    case 'complete': return goal.phase === 'complete';
  }
}
