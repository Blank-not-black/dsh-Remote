import type { AssistantSnapshot, LegacyAssistantData } from './AssistantPreview';
import type { PlanProjection } from './PlanMode';
import type { GoalWire } from './SessionGoals';
import type { QueueRow } from './SessionQueue';

export interface Choice {
  label: string;
  description?: string;
}

export interface Question {
  id: string;
  header?: string;
  question: string;
  detail?: string;
  intent?: QuestionIntent;
  options?: Choice[];
  multiSelect?: boolean;
}

interface QuestionIntent {
  kind: string;
  approve?: string;
  callId?: string;
}

export interface PlanReview {
  id: string;
  document: string;
  approve?: Choice;
  revisions: Choice[];
}

interface LiveReason {
  kind?: string;
}

interface LiveEventData extends LegacyAssistantData {
  reason?: LiveReason;
}

interface LiveSessionEvent {
  type: string;
  seq: number;
  time?: number;
  data?: LiveEventData;
}

interface LivePayload extends AssistantSnapshot {
  type: string;
  sessionId?: string;
  approvalId?: string;
  outcome?: string;
  questionRpcId?: string;
  toolName?: string;
  callId?: string;
  reason?: Object | string | number | boolean;
  arguments?: Object | string | number | boolean;
  questions?: Question[];
  event?: LiveSessionEvent;
  replay?: boolean;
  key?: string;
  value?: PlanProjection | GoalWire | number | null;
  seq?: number;
  items?: QueueRow[];
  running?: boolean;
  pinnedSessionIds?: string[];
}

export interface LiveFrame {
  rpcId?: string;
  remoteEventId?: string;
  payload?: LivePayload;
}

export interface PendingRequest {
  key: string;
  kind: string;
  rpcId: string;
  sessionId: string;
  approvalId?: string;
  reviewReason?: string;
  callId?: string;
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

export const PLAN_FEEDBACK_LIMIT = 2000;

export function planReview(question: Question): PlanReview | undefined {
  if (question.intent?.kind !== 'plan-review' || !question.id) return undefined;
  const options = new Map<string, Choice>();
  if (Array.isArray(question.options)) {
    for (const option of question.options) {
      if (typeof option?.label === 'string' && option.label.trim() && !options.has(option.label)) {
        options.set(option.label, { label: option.label,
          description: typeof option.description === 'string' ? option.description : undefined });
      }
    }
  }
  const approval = question.intent.approve;
  return {
    id: question.id,
    document: typeof question.detail === 'string' ? question.detail : '',
    approve: approval ? options.get(approval) : undefined,
    revisions: Array.from(options.values()).filter(option => option.label !== approval)
  };
}

export function planAnswer(review: PlanReview, approve: boolean, option: string = '',
  feedback: string = ''): QuestionAnswer | undefined {
  if (approve) {
    return review.approve ? { id: review.id, selected: [review.approve.label] } : undefined;
  }
  const custom = feedback.replace(/\r\n?/g, '\n').trim();
  if (custom.length > PLAN_FEEDBACK_LIMIT || (!option && (review.revisions.length || !custom)) ||
    (option && !review.revisions.some(choice => choice.label === option))) return undefined;
  return { id: review.id, selected: option ? [option] : [], custom: custom || undefined };
}

export function planRevision(questions: Question[]): string {
  const plans = questions.filter(question => !!planReview(question));
  return plans.length ? JSON.stringify(plans) : '';
}

export function validPlanAnswers(questions: Question[], answers: QuestionAnswer[]): boolean {
  return questions.every(question => {
    const review = planReview(question);
    if (!review) return true;
    const matching = answers.filter(item => item.id === review.id);
    if (matching.length !== 1) return false;
    const answer = matching[0];
    if (answer.selected.length > 1) return false;
    const option = answer.selected[0] ?? '';
    if (review.approve && option === review.approve.label) return !answer.custom;
    return !!planAnswer(review, false, option, answer.custom);
  });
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
          reviewReason: typeof payload.reason === 'string' ? payload.reason : undefined,
          callId: typeof payload.callId === 'string' ? payload.callId : undefined,
          detail: detail, questions: []
        });
      } else if (payload.type === 'question/requested' && Array.isArray(payload.questions)) {
        const questions = payload.questions.filter(item => typeof item?.id === 'string' && !!item.id &&
          typeof item.question === 'string');
        if (!questions.length) continue;
        const key = 'question:' + frame.rpcId;
        requests.set(key, {
          key: key, kind: 'question', rpcId: frame.rpcId, sessionId: payload.sessionId,
          title: questions.some(question => !!planReview(question)) ? '计划审阅' : '主机提问',
          detail: '', questions: questions
        });
      }
    }
  }
  return Array.from(requests.values());
}
