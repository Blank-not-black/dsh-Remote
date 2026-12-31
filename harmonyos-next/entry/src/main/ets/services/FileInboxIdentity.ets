import type { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import type { HostProfile } from './ConnectionStore';
import { validInboxId, validInboxKey } from './FileInbox';
import { authorizationScope, historyCacheScope } from './HistoryCache';

export const INBOX_PREFS = 'remote_file_inbox';

// Split the old global key only across profiles saved before the upgrade.
// A token-only receipt with multiple possible owners cannot safely be assigned.
export async function migrateInboxIdentity(context: common.Context, profiles: HostProfile[]): Promise<void> {
  const storage = await preferences.getPreferences(context, INBOX_PREFS);
  const legacy = await storage.get('receiver_key', '');
  if (typeof legacy !== 'string' || !validInboxKey(legacy)) return;
  const claims = new Map<string, Set<string>>();
  for (const row of profiles) {
    const scope = authorizationScope(row.lastAddress ?? row.addresses[0] ?? '', row.token, row.computerId);
    if (!scope) continue;
    const old = 'receipt_' + historyCacheScope('file-inbox-device', row.token);
    const scopes = claims.get(old) ?? new Set<string>();
    scopes.add(scope);
    claims.set(old, scopes);
  }
  for (const old of Array.from(claims.keys())) {
    const scopes = Array.from(claims.get(old) ?? new Set<string>());
    for (const scope of scopes) {
      if (!await storage.get('receiver_' + scope, '')) await storage.put('legacy_' + scope, legacy);
    }
    const receipt = await storage.get(old, '');
    if (scopes.length === 1 && typeof receipt === 'string' && validInboxId(receipt)) {
      const key = 'receipt_' + scopes[0];
      if (!await storage.get(key, '')) await storage.put(key, receipt);
      await storage.delete(old);
    }
  }
  await storage.delete('receiver_key');
  await storage.flush();
}

export async function forgetInboxIdentity(context: common.Context, scope: string): Promise<void> {
  if (!scope) return;
  const storage = await preferences.getPreferences(context, INBOX_PREFS);
  await storage.delete('receiver_' + scope);
  await storage.delete('legacy_' + scope);
  await storage.delete('receipt_' + scope);
  await storage.flush();
}
