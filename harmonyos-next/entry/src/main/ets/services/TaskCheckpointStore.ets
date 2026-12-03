import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { TaskCheckpoint, decodeTaskCheckpoint, encodeTaskCheckpoint } from './HostEventResume';

interface CheckpointSave {
  generation: number;
  value: string;
}

const STORAGE = 'remote_task_resume';
const KEY = 'checkpoint';

export class TaskCheckpointStore {
  private readonly context: common.UIAbilityContext;
  private next?: CheckpointSave;
  private saving: boolean = false;
  private signature?: string;
  private generation: number = 0;

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  async load(hostId: string): Promise<TaskCheckpoint | undefined> {
    try {
      const store = await preferences.getPreferences(this.context, STORAGE);
      const saved = await store.get(KEY, '');
      return typeof saved === 'string' ? decodeTaskCheckpoint(saved, hostId) : undefined;
    } catch {
      return undefined;
    }
  }

  checkpoint(data?: TaskCheckpoint, publication: Promise<void> = Promise.resolve()): void {
    const signature = data ? encodeTaskCheckpoint(data, 0) : '';
    if (this.signature === signature) return;
    this.signature = signature;
    const generation = ++this.generation;
    const value = data && signature ? encodeTaskCheckpoint(data) : '';
    void publication.then(() => {
      if (generation !== this.generation) return;
      this.next = { generation: generation, value: value };
      if (!this.saving) void this.drain();
    });
  }

  private async drain(): Promise<void> {
    this.saving = true;
    while (this.next) {
      const current = this.next;
      this.next = undefined;
      try {
        const store = await preferences.getPreferences(this.context, STORAGE);
        if (current.generation !== this.generation) continue;
        if (current.value) await store.put(KEY, current.value);
        else await store.delete(KEY);
        await store.flush();
      } catch {
        if (current.generation === this.generation) this.signature = undefined;
      }
    }
    this.saving = false;
  }
}
