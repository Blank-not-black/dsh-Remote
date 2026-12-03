export interface PlanProjection {
  active?: boolean;
  pending?: boolean;
}

export interface PlanObservation {
  sessionId: string;
  value?: PlanProjection | null;
  seq?: number;
}

export interface CommandOperation {
  id?: string;
  command?: string;
  active: boolean;
  phase: string;
  startedAt?: number;
  executed?: boolean;
}

export function validSequence(value?: number): boolean {
  return Number.isSafeInteger(value) && (value ?? -1) >= 0;
}

export function observedPlan(snapshot?: PlanProjection | null, snapshotSeq?: number,
  event?: PlanObservation): PlanProjection | undefined {
  const current = event && !(validSequence(snapshotSeq) && validSequence(event.seq) &&
    (snapshotSeq ?? 0) > (event.seq ?? 0)) ? event.value : snapshot;
  return current && typeof current.active === 'boolean' ?
    { active: current.active, pending: current.pending === true } : undefined;
}

export function isObservedTarget(plan: PlanProjection | undefined, target: boolean): boolean {
  return !!plan && plan.active === target && !plan.pending;
}

export function samePlanCommand(initial: CommandOperation, current: CommandOperation): boolean {
  if (initial.command !== 'plan' || current.command !== 'plan') return false;
  return sameCommandOperation('plan', initial, current);
}

export function sameCommandOperation(name: string, initial: CommandOperation, current: CommandOperation): boolean {
  if ((initial.command !== undefined && initial.command !== name) ||
    (current.command !== undefined && current.command !== name)) return false;
  if (typeof initial.id === 'string' && initial.id) return current.id === initial.id;
  return Number.isSafeInteger(initial.startedAt) && (initial.startedAt ?? 0) > 0 && current.startedAt === initial.startedAt;
}
