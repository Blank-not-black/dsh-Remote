export interface SlashEntryWire {
  name?: string;
  hint?: string;
  description?: string;
}

export interface SlashEntry {
  name: string;
  hint: string;
  description: string;
  skill: boolean;
}

const NAME = /^[a-z][a-z0-9_-]{0,199}$/;
const HOST_ONLY = ['permission', 'plan', 'compact', 'export'];

export function slashName(line: string): string {
  return /^\/([a-z][a-z0-9_-]{0,199})(?=\s|$)/i.exec(line.trim())?.[1]?.toLowerCase() ?? '';
}

export function slashPrefix(value: string): string | undefined {
  return /^[ \t]*\/([a-z0-9_-]{0,200})$/i.exec(value)?.[1]?.toLowerCase();
}

export function slashCanBecomeMessage(name: string): boolean {
  return !HOST_ONLY.includes(name);
}

export function slashCatalog(commands?: SlashEntryWire[], skills?: SlashEntryWire[]): SlashEntry[] {
  const result = new Map<string, SlashEntry>();
  const append = (entries: SlashEntryWire[] | undefined, skill: boolean): void => {
    if (!Array.isArray(entries)) return;
    for (const value of entries) {
      const name = value?.name;
      if (typeof name !== 'string' || !NAME.test(name) || name === 'export' || result.has(name)) continue;
      result.set(name, { name: name, hint: typeof value.hint === 'string' ? value.hint.slice(0, 120) : '',
        description: typeof value.description === 'string' ? value.description.slice(0, 500) : '', skill: skill });
    }
  };
  append(commands, false);
  append(skills, true);
  return Array.from(result.values());
}
