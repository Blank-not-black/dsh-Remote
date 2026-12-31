import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { TaskCheckpoint, decodeTaskCheckpoint, encodeTaskCheckpoint } from './HostEventResume';

const STORAGE = 'remote_task_resume';
const LEGACY_KEY = 'checkpoint';

export class TaskCheckpointStore {
  private readonly context: common.UIAbilityContext;
  private writes: Map<string, Promise<void>> = new Map();
  private signatures: Map<string, string> = new Map();
  private revisions: Map<string, number> = new Map();

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  async load(scope: string, legacyId: string): Promise<TaskCheckpoint | undefined> {
    if (!scope) return undefined;
    try {
      await this.writes.get(scope);
      const store = await preferences.getPreferences(this.context, STORAGE);
      const saved = await store.get(scope, '');
      if (typeof saved === 'string' && saved) return decodeTaskCheckpoint(saved, scope);
      // Accept the pre-upgrade single slot only under its original local profile.
      const raw = await store.get(LEGACY_KEY, '');
      const legacy = typeof raw === 'string' ? decodeTaskCheckpoint(raw, legacyId) : undefined;
      if (!legacy) return undefined;
      const data: TaskCheckpoint = { hostId: scope, position: legacy.position, runs: legacy.runs };
      const encoded = encodeTaskCheckpoint(data);
      if (encoded && !this.writes.has(scope)) {
        await store.put(scope, encoded);
        await store.delete(LEGACY_KEY);
        await store.flush();
      }
      return data;
    } catch {
      return undefined;
    }
  }

  checkpoint(data: TaskCheckpoint, publication: Promise<void>): void {
    const scope = data.hostId;
    if (!scope) return;
    const signature = encodeTaskCheckpoint(data, 0);
    if (this.signatures.get(scope) === signature) return;
    this.signatures.set(scope, signature);
    this.enqueue(scope, signature ? encodeTaskCheckpoint(data) : '', publication, '');
  }

  forget(scope: string, legacyId: string): void {
    if (!scope) return;
    this.signatures.delete(scope);
    this.enqueue(scope, '', Promise.resolve(), legacyId);
  }

  // Serialize writes per grant. A late publication from A cannot cancel B's
  // write. A queued deletion wins over an older notification for that grant.
  private enqueue(scope: string, value: string, publication: Promise<void>, legacyId: string): void {
    const revision = (this.revisions.get(scope) ?? 0) + 1;
    this.revisions.set(scope, revision);
    const prior = this.writes.get(scope) ?? Promise.resolve();
    const write = Promise.all([prior, publication]).then(async (): Promise<void> => {
      if (revision !== this.revisions.get(scope)) return;
      const store = await preferences.getPreferences(this.context, STORAGE);
      if (value) await store.put(scope, value);
      else {
        await store.delete(scope);
        if (legacyId) {
          const raw = await store.get(LEGACY_KEY, '');
          if (typeof raw === 'string' && decodeTaskCheckpoint(raw, legacyId)) await store.delete(LEGACY_KEY);
        }
      }
      await store.flush();
    }).catch(() => {
      if (revision === this.revisions.get(scope)) this.signatures.delete(scope);
    }).finally(() => {
      if (revision === this.revisions.get(scope)) {
        this.writes.delete(scope);
        this.revisions.delete(scope);
      }
    });
    this.writes.set(scope, write);
  }
}
