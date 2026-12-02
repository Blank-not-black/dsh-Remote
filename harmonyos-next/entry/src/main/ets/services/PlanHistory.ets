interface PlanArguments {
  plan?: string;
}

interface ResultContent {
  type: string;
  text?: string;
}

export interface PlanLogResult {
  text?: string;
  source?: PlanLogSource;
  content?: ResultContent[];
}

export interface PlanLogSource {
  callId?: string;
}

export interface PlanLogData {
  name?: string;
  toolName?: string;
  callId?: string;
  arguments?: PlanArguments | string;
  args?: PlanArguments | string;
  input?: PlanArguments | string;
  error?: Object;
  ok?: boolean;
  isError?: boolean;
  result?: PlanLogResult | string;
  output?: PlanLogResult | string;
  message?: PlanLogResult;
  content?: ResultContent[];
}

export interface PlanLogEvent {
  type: string;
  seq: number;
  data?: PlanLogData;
}

type PlanOutcome = 'approved' | 'revised' | 'failed' | 'unknown';

interface PlanCall {
  seq: number;
  callId: string;
  title: string;
  document: string;
}

interface OutcomeEvent {
  seq: number;
  outcome: PlanOutcome;
}

export interface PlanRecord extends PlanCall {
  outcome: PlanOutcome;
}

function documentFrom(args?: PlanArguments | string): string {
  try {
    const value = typeof args === 'string' ? JSON.parse(args) as PlanArguments : args;
    return typeof value?.plan === 'string' && value.plan.trim() ? value.plan : '';
  } catch {
    return '';
  }
}

function resultFrom(data: PlanLogData): PlanOutcome {
  if (data.error !== undefined || data.ok === false || data.isError === true) return 'failed';
  const result = data.result ?? data.output ?? data.message;
  const content = typeof result !== 'string' ? result?.content : undefined;
  const blocks = Array.isArray(content) ? content : data.content;
  const body = typeof result === 'string' ? result : typeof result?.text === 'string' ? result.text :
    Array.isArray(blocks) ? blocks.filter(block => block?.type === 'text' &&
      typeof block.text === 'string').map(block => block.text).join('\n') : '';
  if (/plan approved/i.test(body)) return 'approved';
  if (/dismissed|keep planning/i.test(body)) return 'revised';
  return 'unknown';
}

export function planOutcomeLabel(record: PlanRecord): string {
  if (record.outcome === 'approved') return '已批准';
  if (record.outcome === 'revised') return '继续完善';
  if (record.outcome === 'failed') return '审阅未完成';
  return '结果未知';
}

export class PlanHistory {
  private readonly calls: Map<string, PlanCall> = new Map();
  private readonly outcomes: Map<string, OutcomeEvent> = new Map();

  clear(): void {
    this.calls.clear();
    this.outcomes.clear();
  }

  add(event: PlanLogEvent): void {
    const data = event.data;
    if (!data || !Number.isSafeInteger(event.seq)) return;
    if (event.type === 'tool/call' && (data.name ?? data.toolName) === 'exit_plan_mode') {
      const callId = typeof data.callId === 'string' ? data.callId : '';
      const id = callId || 'seq-' + event.seq;
      if ((this.calls.get(id)?.seq ?? -1) >= event.seq) return;
      const document = documentFrom(data.arguments ?? data.args ?? data.input);
      if (!document) return;
      const heading = document.match(/^ {0,3}#{1,6}[ \t]+([^\r\n]+)$/m);
      this.calls.set(id, { seq: event.seq, callId: callId, title: heading?.[1].trim() || '未命名计划', document: document });
      if (this.calls.size > 20) {
        const oldest = Array.from(this.calls.entries()).sort((left, right) => left[1].seq - right[1].seq)[0];
        this.calls.delete(oldest[0]);
      }
    } else if (event.type === 'tool/result') {
      const callId = data.callId ?? data.message?.source?.callId;
      if (typeof callId !== 'string' || !callId || (this.outcomes.get(callId)?.seq ?? -1) >= event.seq) return;
      const outcome = resultFrom(data);
      if (outcome === 'unknown') return;
      this.outcomes.set(callId, { seq: event.seq, outcome: outcome });
      if (this.outcomes.size > 160) {
        const oldest = Array.from(this.outcomes.entries()).sort((left, right) => left[1].seq - right[1].seq)[0];
        this.outcomes.delete(oldest[0]);
      }
    }
  }

  records(): PlanRecord[] {
    return Array.from(this.calls.values()).sort((left, right) => right.seq - left.seq).map((call): PlanRecord => {
      const result = this.outcomes.get(call.callId);
      return { seq: call.seq, callId: call.callId, title: call.title, document: call.document,
        outcome: result && result.seq > call.seq ? result.outcome : 'unknown' };
    });
  }
}
