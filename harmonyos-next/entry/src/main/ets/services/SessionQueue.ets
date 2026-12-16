export type QueuePlacement = 'queued' | 'steering' | 'context';
export type QueueAction = 'edit' | 'steer' | 'remove';

interface QueueAttachment {
  name?: string;
}

export interface QueueBlock {
  type: string;
  text?: string;
  name?: string;
  attachment?: QueueAttachment;
}

interface QueueMessage {
  content?: QueueBlock[];
}

export interface QueueRow {
  id: string;
  placement: QueuePlacement;
  content?: QueueBlock[];
  message?: QueueMessage;
}

export interface QueueView {
  items: QueueRow[];
  seq?: number;
  running?: boolean;
}

export interface QueueObservation {
  sessionId: string;
  queue: QueueView;
  sequence?: number;
}

export interface QueueFeed {
  epoch: number;
  sessions: QueueObservation[];
}

interface QueueChange {
  kind: QueueAction;
  content?: QueueBlock[];
}

export interface QueueMutation {
  sessionId: string;
  itemId: string;
  action: QueueChange;
  expectedContent?: QueueBlock[];
}

export interface QueueRisk {
  sessionId: string;
  operationId?: string;
  accepted: boolean;
  pending?: boolean;
}

export function readQueue(items?: QueueRow[], seq?: number, running?: boolean): QueueView | undefined {
  if (!Array.isArray(items)) return undefined;
  const identities = new Set<string>();
  for (const row of items) {
    if (typeof row?.id !== 'string' || !row.id || identities.has(row.id) ||
      (row.placement !== 'queued' && row.placement !== 'steering' && row.placement !== 'context')) return undefined;
    identities.add(row.id);
  }
  return { items: items, seq: Number.isSafeInteger(seq) && (seq ?? -1) >= 0 ? seq : undefined, running: running };
}

export function queueIsOlder(incoming: QueueView, sequence?: number): boolean {
  return incoming.seq !== undefined && sequence !== undefined && incoming.seq < sequence;
}

// Web 0.8 treats a conversation as busy when it is running or still has a message waiting for the next turn.
export function queueBusy(running: boolean, queue?: QueueView): boolean {
  return running || (queue !== undefined && queue.items.some(item => item.placement === 'queued'));
}

// A queued item can only be promoted to the current turn while the Host reports the session as running.
export function queueCanSteer(row: QueueRow, running: boolean): boolean {
  return running === true && row.placement === 'queued';
}

function queueContent(row: QueueRow): QueueBlock[] {
  const content = row.message?.content ?? row.content;
  return Array.isArray(content) ? content : [];
}

export function queueEditable(row: QueueRow): boolean {
  const content = queueContent(row);
  return row.placement !== 'context' && content.length > 0 &&
    content.every(block => block?.type === 'text' && typeof block.text === 'string');
}

export function queueText(row: QueueRow): string {
  return queueContent(row).filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text ?? '').join('\n');
}

export function queueAttachments(row: QueueRow): string[] {
  return queueContent(row).filter(block => block?.type && block.type !== 'text')
    .map(block => block.attachment?.name || block.name || (block.type === 'image' ? '图片' : '附件'));
}

export function queueRowKey(row: QueueRow): string {
  return JSON.stringify([row.id, row.placement, queueText(row), queueAttachments(row), queueEditable(row)]);
}

export function queueMutation(sessionId: string, current: QueueView, original: QueueRow, kind: QueueAction,
  text: string = ''): QueueMutation | undefined {
  const row = current.items.find(item => item.id === original.id);
  if (!row || row.placement === 'context') return undefined;
  if (kind === 'steer' && (row.placement !== 'queued' || current.running !== true)) return undefined;
  if (kind !== 'edit') return { sessionId: sessionId, itemId: row.id, action: { kind: kind } };
  if (!text.trim() || text === queueText(row) || !queueEditable(original) || !queueEditable(row) ||
    JSON.stringify(queueContent(original)) !== JSON.stringify(queueContent(row))) return undefined;
  return { sessionId: sessionId, itemId: row.id, action: { kind: 'edit', content: [{ type: 'text', text: text }] },
    expectedContent: queueContent(row) };
}

export function queueWriteVisible(current: QueueView, mutation: QueueMutation): boolean {
  const row = current.items.find(item => item.id === mutation.itemId);
  if (!row) return true;
  if (mutation.action.kind === 'steer') return row.placement === 'steering';
  return mutation.action.kind === 'edit' && queueEditable(row) &&
    queueText(row) === mutation.action.content?.[0]?.text;
}
