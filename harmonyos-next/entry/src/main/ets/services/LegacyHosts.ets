import type { HostProfile, SavedHosts } from './ConnectionStore';

interface LegacyServer {
  id?: string;
  url?: string;
  note?: string;
  group?: string;
  token?: string;
}

function legacyCredential(value?: string): string {
  const token = typeof value === 'string' ? value.trim() : '';
  return /^[\x21-\x7e]+$/.test(token) ? token : '';
}

function legacyText(value?: string): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function readLegacyHosts(value: string, selected: string,
  normalizeAddress: (address: string) => string): SavedHosts {
  const rows = JSON.parse(value) as LegacyServer[];
  if (!Array.isArray(rows)) throw new Error('旧版主机列表格式有误。');
  const profiles: HostProfile[] = [];
  const occupied = new Set<string>();
  const originalIds = new Set<string>();
  rows.forEach(row => {
    if (typeof row?.id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(row.id)) originalIds.add(row.id);
  });
  let activeId = '';
  rows.forEach((row: LegacyServer, index: number) => {
    if (typeof row?.url !== 'string') return;
    let address: string;
    try {
      address = normalizeAddress(row.url);
    } catch {
      return;
    }
    let id = typeof row.id === 'string' && originalIds.has(row.id) && !occupied.has(row.id) ? row.id : '';
    if (!id) {
      const base = 'legacy-host-' + (index + 1);
      id = base;
      let suffix = 1;
      while (originalIds.has(id) || occupied.has(id)) id = base + '-' + suffix++;
    }
    occupied.add(id);
    profiles.push({ id: id, addresses: [address], token: legacyCredential(row.token), lastAddress: address,
      note: legacyText(row.note), group: legacyText(row.group) });
    if (!activeId && selected && row.id === selected) activeId = id;
  });
  return { profiles: profiles, activeId: activeId };
}
