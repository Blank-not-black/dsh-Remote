export const TASK_ENDED = 1;
export const TASK_GOAL_COMPLETED = 2;
export const TASK_ERROR = 3;

const MAX_SESSIONS = 512;
const MAX_HOST_EVENTS = 1024;

export interface TaskResult {
  sessionId: string;
  eventSeq?: number;
  run: number;
  outcome: number;
}

interface TaskRun {
  run: number;
  running: boolean;
  outcome: number;
  muxSeq: number;
  terminalSeq?: number;
}

export interface TaskRunSnapshot extends TaskRun {
  sessionId: string;
}

export class TaskReminders {
  private readonly sessions: Map<string, TaskRun> = new Map();
  private readonly hostEvents: Set<string> = new Set();
  private nextRun: number = 0;

  clear(): void {
    this.sessions.clear();
    this.hostEvents.clear();
  }

  remove(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  snapshot(): TaskRunSnapshot[] {
    const rows: TaskRunSnapshot[] = [];
    this.sessions.forEach((run, id) => {
      if (run.run && id.length <= 256) rows.push({ sessionId: id, run: run.run, running: run.running,
        outcome: run.outcome, muxSeq: run.muxSeq });
    });
    return rows;
  }

  restore(rows: TaskRunSnapshot[]): boolean {
    if (!Array.isArray(rows) || rows.length > MAX_SESSIONS) return false;
    const ids = new Set<string>();
    const runs = new Set<number>();
    for (const row of rows) {
      if (typeof row?.sessionId !== 'string' || !row.sessionId || row.sessionId.length > 256 ||
        !Number.isSafeInteger(row.run) || row.run <= 0 || typeof row.running !== 'boolean' ||
        !Number.isInteger(row.outcome) || row.outcome < 0 || row.outcome > TASK_ERROR ||
        !Number.isSafeInteger(row.muxSeq) || row.muxSeq < -1 || ids.has(row.sessionId) || runs.has(row.run)) return false;
      ids.add(row.sessionId);
      runs.add(row.run);
    }
    this.clear();
    for (const row of rows) {
      this.remember(row.sessionId, { run: row.run, running: row.running, outcome: row.outcome, muxSeq: row.muxSeq });
      this.nextRun = Math.max(this.nextRun, row.run);
    }
    return true;
  }

  seed(sessionId: string, running: boolean): void {
    if (running && !this.sessions.has(sessionId)) this.start(sessionId, -1);
  }

  host(sessionId: string, type: string, running?: boolean, id?: string): TaskResult | undefined {
    if (type !== 'host/agent-error' && (type !== 'host/session-status' || typeof running !== 'boolean')) return undefined;
    if (id && id.length <= 160) {
      if (this.hostEvents.has(id)) return undefined;
      if (this.hostEvents.size >= MAX_HOST_EVENTS) {
        const oldest = this.hostEvents.values().next().value as string | undefined;
        if (oldest) this.hostEvents.delete(oldest);
      }
      this.hostEvents.add(id);
    }
    const current = this.sessions.get(sessionId);
    if (type === 'host/agent-error') {
      const run = current?.run ? current : this.start(sessionId, -1);
      run.running = false;
      return this.advance(sessionId, run, TASK_ERROR);
    }
    if (running) {
      if (!current?.running) this.start(sessionId, current?.muxSeq ?? -1);
    } else if (current?.running) {
      current.running = false;
      return this.advance(sessionId, current, TASK_ENDED);
    } else if (!current) {
      this.remember(sessionId, { run: 0, running: false, outcome: 0, muxSeq: -1 });
    }
    return undefined;
  }

  mux(sessionId: string, type: string, seq: number, reason?: string): TaskResult | undefined {
    const run = this.sessions.get(sessionId);
    if (!run?.run || !Number.isSafeInteger(seq) || seq <= run.muxSeq) return undefined;
    run.muxSeq = seq;
    if (type === 'turn/start') run.terminalSeq = undefined;
    if (seq > 0 && (type === 'agent/error' || type === 'goal/completed' || type === 'turn/end')) run.terminalSeq = seq;
    if (type === 'goal/completed' && run.running) return this.advance(sessionId, run, TASK_GOAL_COMPLETED);
    if (type === 'agent/error' || (type === 'turn/end' && reason === 'error')) {
      return this.advance(sessionId, run, TASK_ERROR);
    }
    return undefined;
  }

  private start(sessionId: string, muxSeq: number): TaskRun {
    const run: TaskRun = { run: ++this.nextRun, running: true, outcome: 0, muxSeq: muxSeq };
    this.remember(sessionId, run);
    return run;
  }

  private remember(sessionId: string, run: TaskRun): void {
    this.sessions.delete(sessionId);
    if (this.sessions.size >= MAX_SESSIONS) {
      const first = this.sessions.keys().next().value as string | undefined;
      if (first) this.sessions.delete(first);
    }
    this.sessions.set(sessionId, run);
  }

  private advance(sessionId: string, run: TaskRun, outcome: number): TaskResult | undefined {
    if (outcome <= run.outcome) return undefined;
    run.outcome = outcome;
    const result: TaskResult = { sessionId: sessionId, run: run.run, outcome: outcome };
    if (run.terminalSeq) result.eventSeq = run.terminalSeq;
    return result;
  }
}
