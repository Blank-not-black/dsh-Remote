import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { encodeProgress, parseProgress, persistedProgress, OnboardingProgress } from './Onboarding';

/*
 * Device-local onboarding progress. One global record per device, never per host:
 * the guide describes the client, so switching hosts must not restart or duplicate it.
 *
 * Store: `remote_onboarding`; key: `progress`; value: the schema/step/status JSON only.
 * The accepted-message flag is not stored at all (see services/Onboarding.ets).
 */

const STORAGE = 'remote_onboarding';
const KEY = 'progress';

export class OnboardingStore {
  private readonly context: common.UIAbilityContext;
  private next?: string;
  private saved?: string;
  private saving: boolean = false;

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  async load(): Promise<OnboardingProgress> {
    try {
      const store = await preferences.getPreferences(this.context, STORAGE);
      const saved = await store.get(KEY, '');
      const raw = typeof saved === 'string' ? saved : '';
      this.saved = raw;
      return parseProgress(raw);
    } catch {
      return parseProgress('');
    }
  }

  /** Persists progress, folding an accepted message into the stored step. */
  save(progress: OnboardingProgress, sent: boolean): void {
    const value = encodeProgress(persistedProgress(progress, sent));
    if (value === this.saved && this.next === undefined) return;
    this.next = value;
    if (!this.saving) void this.drain();
  }

  private async drain(): Promise<void> {
    this.saving = true;
    while (this.next !== undefined) {
      const value = this.next;
      this.next = undefined;
      try {
        const store = await preferences.getPreferences(this.context, STORAGE);
        await store.put(KEY, value);
        await store.flush();
        this.saved = value;
      } catch {
      }
    }
    this.saving = false;
  }
}
