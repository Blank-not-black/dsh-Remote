import type { LiveFrame } from './Interactions';

export interface HostEventPosition {
  epoch: string;
  seq: number;
}

interface HostEventRecord {
  seq?: number;
  event: LiveFrame;
}

export interface HostResumeRange {
  since: number;
  events: HostEventRecord[];
}

export interface HostTaskRecovery {
  reset: boolean;
  frames: LiveFrame[];
}

export function hostEventPosition(epoch?: string, seq?: number): HostEventPosition | undefined {
  if (typeof epoch !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(epoch) ||
    typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return undefined;
  return { epoch: epoch, seq: seq };
}

export class HostEventResume {
  private cursor?: HostEventPosition;

  get position(): HostEventPosition | undefined {
    return this.cursor;
  }

  checkpoint(next?: HostEventPosition): void {
    this.cursor = next;
  }

  observe(frames: LiveFrame[]): void {
    const current = this.cursor;
    if (!current) return;
    for (const frame of frames) {
      const id = frame?.remoteEventId;
      if (typeof id !== 'string') continue;
      const parts = /^([A-Za-z0-9_-]{1,128}):host:([1-9]\d*)$/.exec(id);
      if (!parts || parts[1] !== current.epoch) continue;
      const seq = Number(parts[2]);
      if (Number.isSafeInteger(seq) && seq > current.seq) current.seq = seq;
    }
  }

  recover(next?: HostEventPosition, range?: HostResumeRange, gap: boolean = false): HostTaskRecovery | undefined {
    const previous = this.cursor;
    this.checkpoint(next);
    if (!previous) return undefined;
    if (gap || !next || previous.epoch !== next.epoch || next.seq < previous.seq ||
      (previous.seq !== next.seq && (range?.since !== previous.seq || !Array.isArray(range?.events)))) {
      return { reset: true, frames: [] };
    }
    if (previous.seq === next.seq) return undefined;
    let seq = previous.seq;
    const frames: LiveFrame[] = [];
    for (const record of range?.events ?? []) {
      const position = record?.seq;
      if (typeof position !== 'number' || !Number.isSafeInteger(position) || position <= seq || position > next.seq) {
        return { reset: true, frames: [] };
      }
      seq = position;
      const frame = record.event;
      const payload = frame?.payload;
      if (!payload?.sessionId || payload.replay === true) continue;
      if (payload.type !== 'host/agent-error' && payload.type !== 'host/session-removed' &&
        (payload.type !== 'host/session-status' || typeof payload.running !== 'boolean')) continue;
      if ((frame.remoteEventId && frame.remoteEventId !== next.epoch + ':host:' + seq) || frames.length >= 128) {
        return { reset: true, frames: [] };
      }
      frames.push(frame);
    }
    return frames.length ? { reset: false, frames: frames } : undefined;
  }
}
