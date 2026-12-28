import { i18n } from '@kit.LocalizationKit';
import { preferences } from '@kit.ArkData';
import type { common } from '@kit.AbilityKit';

import { UI_LANGUAGE } from './UiLabels';
const CHOICE = 'remoteUiChoice';
let revision: number = 0;
let pending: Promise<void> = Promise.resolve();

export function resolveLanguage(choice: string, system: string): string {
  if (choice === 'zh' || choice === 'en') return choice;
  return /^en(?:$|[-_])/i.test(system) ? 'en' : 'zh';
}

export function updateLanguage(choice: string): void {
  let system = '';
  try { system = i18n.System.getSystemLanguage(); } catch {}
  AppStorage.setOrCreate(CHOICE, choice);
  AppStorage.setOrCreate(UI_LANGUAGE, resolveLanguage(choice, system));
}

export async function restoreLanguage(context: common.Context): Promise<void> {
  const start = revision;
  try {
    const store = await preferences.getPreferences(context, 'remote_language');
    const choice = await store.get('language', 'system');
    if (revision === start) updateLanguage(choice === 'zh' || choice === 'en' ? choice : 'system');
  } catch {
    if (revision === start) updateLanguage('system');
  }
}

export function saveLanguage(context: common.Context, choice: string): Promise<void> {
  revision++;
  updateLanguage(choice);
  pending = pending.catch(() => {}).then(async () => {
    const store = await preferences.getPreferences(context, 'remote_language');
    await store.put('language', choice);
    await store.flush();
  });
  return pending;
}
