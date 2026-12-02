import { AssistantSnapshot, LegacyAssistantData } from './AssistantPreview';

export interface Choice {
  label: string;
  description?: string;
}

export interface Question {
  id: string;
  header?: string;
  question: string;
  options?: Choice[];
  multiSelect?: boolean;
}

interface LiveSessionEvent {
  type: string;
  seq: number;
  data?: LegacyAssistantData;
}

interface LivePayload extends AssistantSnapshot {
  type: string;
  sessionId?: string;
  approvalId?: string;
  questionRpcId?: string;
  toolName?: string;
  callId?: string;
  reason?: Object | string | number | boolean;
  arguments?: Object | string | number | boolean;
  questions?: Question[];
  event?: LiveSessionEvent;
  replay?: boolean;
  key?: string;
  running?: boolean;
}

export interface LiveFrame {
  rpcId?: string;
  payload?: LivePayload;
}

export interface PendingRequest {
  key: string;
  kind: string;
  rpcId: string;
  sessionId: string;
  approvalId?: string;
  title: string;
  detail: string;
  questions: Question[];
}

export interface QuestionAnswer {
  id: string;
  selected: string[];
  custom?: string;
}

interface QuestionResult {
  answers: QuestionAnswer[];
}

export interface PendingResponse {
  sessionId: string;
  approvalId?: string;
  outcome?: string;
  answer?: QuestionResult;
}

interface ResponseResult {
  ok: boolean;
  value: PendingResponse;
}

export interface ClientResponse {
  type: string;
  rpcId: string;
  result: ResponseResult;
}

function description(value?: Object | string | number | boolean): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value, undefined, 2);
}

export function updatePending(previous: PendingRequest[], frames: LiveFrame[]): PendingRequest[] {
  const requests = new Map<string, PendingRequest>();
  previous.forEach(item => requests.set(item.key, item));
  for (const frame of frames) {
    const payload = frame?.payload;
    if (!payload) continue;
    if (payload.type === 'approval/resolved' && payload.approvalId) {
      requests.delete('approval:' + payload.approvalId);
    } else if (payload.type === 'question/resolved' && payload.questionRpcId) {
      requests.delete('question:' + payload.questionRpcId);
    } else if (typeof frame.rpcId === 'string' && frame.rpcId && typeof payload.sessionId === 'string' && payload.sessionId) {
      if (payload.type === 'approval/requested' && typeof payload.approvalId === 'string' && payload.approvalId) {
        const key = 'approval:' + payload.approvalId;
        const detail = [description(payload.reason), description(payload.arguments), payload.callId]
          .filter(item => !!item).join('\n\n');
        requests.set(key, {
          key: key, kind: 'approval', rpcId: frame.rpcId, sessionId: payload.sessionId, approvalId: payload.approvalId,
          title: typeof payload.toolName === 'string' && payload.toolName ? payload.toolName : '工具审批',
          detail: detail, questions: []
        });
      } else if (payload.type === 'question/requested' && Array.isArray(payload.questions)) {
        const questions = payload.questions.filter(item => typeof item?.id === 'string' && !!item.id &&
          typeof item.question === 'string');
        if (!questions.length) continue;
        const key = 'question:' + frame.rpcId;
        requests.set(key, {
          key: key, kind: 'question', rpcId: frame.rpcId, sessionId: payload.sessionId,
          title: '主机提问', detail: '', questions: questions
        });
      }
    }
  }
  return Array.from(requests.values());
}
