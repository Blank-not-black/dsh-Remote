export interface AssistantBlock {
  turn?: number;
  step?: number;
  index: number;
  text: string;
}

interface FinalBlock {
  type: string;
  text?: string;
  content?: string;
}

interface AssistantChunk {
  type: string;
  index: number;
  blockType?: string;
  block?: FinalBlock;
  text?: string;
}

export interface LegacyAssistantData {
  turn?: number;
  step?: number;
  index?: number;
  chunk?: AssistantChunk;
  texts?: string[];
  text?: string;
}

export interface AssistantSnapshot {
  partialReasoning?: AssistantBlock[];
  partialText?: AssistantBlock[];
}

const LIMIT = 12000;
const MAX_BLOCKS = 64;

export function isAssistantChunk(type: string): boolean {
  return type === 'assistant/chunk' || type === 'reasoning-chunks';
}

function validIndex(index: number): boolean {
  return Number.isSafeInteger(index) && index >= 0 && index < MAX_BLOCKS;
}

function stepKey(turn?: number, step?: number): string {
  return Number.isSafeInteger(turn) && Number.isSafeInteger(step) ? String(turn) + ':' + String(step) : '';
}

function visibleText(blocks: Map<number, string>): string {
  return Array.from(blocks.keys()).sort((left, right) => left - right)
    .map(index => blocks.get(index) ?? '').filter(text => !!text).join('\n\n').slice(0, LIMIT);
}

export class AssistantPreview {
  private readonly reasons: Map<number, string> = new Map();
  private readonly answers: Map<number, string> = new Map();
  private readonly committed: Set<string> = new Set();
  private turn?: number;
  private step?: number;
  private lastLegacySeq: number = -1;

  clear(): void {
    this.committed.clear();
    this.resetLive();
  }

  resetLive(): void {
    this.reasons.clear();
    this.answers.clear();
    this.turn = undefined;
    this.step = undefined;
    this.lastLegacySeq = -1;
  }

  replace(snapshot: AssistantSnapshot): boolean {
    if (!Array.isArray(snapshot.partialReasoning) && !Array.isArray(snapshot.partialText)) return false;
    const first = snapshot.partialText?.[0] ?? snapshot.partialReasoning?.[0];
    if (first && this.committed.has(stepKey(first.turn, first.step))) return false;
    this.replaceBlocks(this.reasons, snapshot.partialReasoning);
    this.replaceBlocks(this.answers, snapshot.partialText);
    this.turn = first?.turn;
    this.step = first?.step;
    return true;
  }

  private replaceBlocks(target: Map<number, string>, blocks?: AssistantBlock[]): void {
    if (!Array.isArray(blocks)) return;
    target.clear();
    let remaining = LIMIT;
    for (const block of blocks) {
      if (remaining <= 0) break;
      if (!block || !validIndex(block.index) || typeof block.text !== 'string' || target.has(block.index)) continue;
      const text = block.text.slice(0, remaining);
      target.set(block.index, text);
      remaining -= text.length;
    }
  }

  commit(data?: LegacyAssistantData): boolean {
    const key = stepKey(data?.turn, data?.step);
    if (!key) return false;
    this.committed.add(key);
    if (this.committed.size > 128) this.committed.delete(this.committed.values().next().value);
    if (key !== stepKey(this.turn, this.step) || (!this.answers.size && !this.reasons.size)) return false;
    this.reasons.clear();
    this.answers.clear();
    return true;
  }

  applyLegacy(type: string, seq: number, data?: LegacyAssistantData): boolean {
    if (type === 'assistant/message' && stepKey(data?.turn, data?.step)) return this.commit(data);
    if (type === 'assistant/message' || type === 'assistant/attempt' || type === 'turn/end') {
      if (!this.answers.size && !this.reasons.size) return false;
      if (this.turn !== undefined && data?.turn !== undefined && this.turn !== data.turn) return false;
      if (type !== 'turn/end' && this.step !== undefined && data?.step !== undefined && this.step !== data.step) return false;
      this.reasons.clear();
      this.answers.clear();
      return true;
    }
    if (!isAssistantChunk(type) || !data) return false;
    if (this.committed.has(stepKey(data.turn, data.step))) return false;
    if (Number.isSafeInteger(seq)) {
      if (seq <= this.lastLegacySeq) return false;
      this.lastLegacySeq = seq;
    }
    const chunk = data.chunk;
    const index = chunk?.index ?? data.index ?? -1;
    if (!validIndex(index)) return false;
    const kind = type === 'reasoning-chunks' || chunk?.type === 'reasoning-delta' ? 'reasoning'
      : chunk?.type === 'text-delta' ? 'text'
      : chunk?.type === 'block-start' ? chunk.blockType
      : chunk?.type === 'block-end' ? chunk.block?.type : '';
    if (kind !== 'reasoning' && kind !== 'text') return false;
    if (this.turn !== data.turn || this.step !== data.step) {
      this.reasons.clear();
      this.answers.clear();
      this.turn = data.turn;
      this.step = data.step;
    }
    const blocks = kind === 'reasoning' ? this.reasons : this.answers;
    let text: string;
    if (chunk?.type === 'block-start') text = '';
    else if (chunk?.type === 'block-end') text = chunk.block?.text ?? chunk.block?.content ?? '';
    else {
      const delta = type === 'reasoning-chunks' && Array.isArray(data.texts) ? data.texts.join('') : chunk?.text ?? data.text ?? '';
      text = (blocks.get(index) ?? '') + delta;
    }
    let room = LIMIT;
    blocks.forEach((value: string, key: number) => { if (key !== index) room -= value.length; });
    blocks.set(index, text.slice(0, Math.max(0, room)));
    return true;
  }

  answer(): string {
    return visibleText(this.answers);
  }

  reasoning(): string {
    return visibleText(this.reasons);
  }
}
