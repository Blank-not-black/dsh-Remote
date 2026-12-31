import type { HistoryEntry } from './Gateway';
import { imageReference, ImageReference } from './ChatImageFormat';

export interface WindowHistory {
  available: boolean;
  shots: ImageReference[];
  turn?: number;
  ended?: boolean;
  app?: string;
  description?: string;
  windowSeen?: boolean;
}

interface WindowArgs {
  description?: string;
  method?: string;
  params?: WindowParams;
}
interface WindowParams {
  windowId?: string;
}
interface WindowApp {
  name?: string;
  appHandle?: string;
}
function windowText(value: string, length: number): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, length) : '';
}
function parseWindow(raw?: Object): WindowArgs {
  if (typeof raw !== 'string') return (raw ?? {}) as WindowArgs;
  if (raw.length > 65536) return {};
  try {
    return (JSON.parse(raw) ?? {}) as WindowArgs;
  } catch {
    return {};
  }
}
function selectedApp(text?: string): string {
  if (!text || text.length > 65536) return '';
  try {
    const app = JSON.parse(text) as WindowApp;
    if (!app?.appHandle || !app.name || /[\\/]/.test(app.name)) return '';
    return windowText(app.name, 120);
  } catch {
    return '';
  }
}

export function floatAxis(start: number, delta: number, area: number, size: number): number {
  if (!Number.isFinite(area) || !Number.isFinite(size) || area <= size) return 0;
  const margin = Math.min(8, (area - size) / 2);
  return Math.max(margin, Math.min(area - size - margin, Number.isFinite(start + delta) ? start + delta : margin));
}

// Only retain references for this turn. Neither a tool name on a result nor
// an arbitrary chat image is proof that the image came from a window.
export function windowHistory(entries: HistoryEntry[]): WindowHistory {
  const result: WindowHistory = { available: false, shots: [] };
  const calls = new Set<string>();
  const seen = new Set<string>();
  let start = entries.length - 1;
  while (start >= 0 && entries[start]?.event?.type !== 'turn/start') start--;
  if (start < 0) return result;
  for (let index = start + 1; index < entries.length; index++) {
    const event = entries[index]?.event;
    if (event?.type === 'turn/end' && result.available) result.ended = true;
    const data = event?.data;
    if (!data) continue;
    if (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start' || event.type === 'tool/ptc-dispatch') {
      const key = data.subCallId || data.callId || data.message?.source?.callId || data.message?.toolCallId;
      const name = data.name || data.toolName;
      if (!key || typeof key !== 'string' || key.length > 256) continue;
      if (name === 'cua_run_code' || name === 'cua') {
        const args = parseWindow(data.arguments ?? data.args ?? data.input);
        const description = windowText(args.description ?? '', 180);
        if (description) result.description = description;
        if (event.type === 'tool/ptc-dispatch' && data.rootCallId && calls.has(data.rootCallId) && !data.isError) {
          if (args.params?.windowId) result.windowSeen = true;
          if (args.method === 'getApp' && data.content?.[0]?.type === 'text') {
            const name = selectedApp(data.content[0].text);
            if (name && name !== result.app) {
              if (result.app) {
                result.shots = [];
                seen.clear();
                calls.clear();
              }
              result.app = name;
            }
          }
        }
        calls.add(key);
        result.available = true;
        result.turn = entries[start].event.seq;
        result.ended = false;
      } else calls.delete(key);
      continue;
    }
    if (event.type !== 'tool/result') continue;
    const id = data.callId || data.message?.source?.callId || data.message?.toolCallId;
    if (!id || !calls.delete(id) || data.isError || data.ok === false || data.error) continue;
    const content = data.message?.content ?? data.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type !== 'image') continue;
      const ref = imageReference(block.attachment);
      if (!ref) continue;
      const key = ref.attachmentId.replace(/^sha256:/, '');
      if (seen.has(key)) continue;
      seen.add(key);
      ref.name = undefined;
      result.shots.unshift(ref);
      if (result.shots.length > 6) result.shots.pop();
    }
  }
  return result;
}
