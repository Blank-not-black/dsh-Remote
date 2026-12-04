export type FeedbackType = 'bug' | 'suggestion' | 'other';
export const FEEDBACK_LIMIT = 20000;
export const CONTACT_LIMIT = 200;
export const ANNOUNCEMENT_BYTES = 512 * 1024;
export const HISTORY_BYTES = 2 * 1024 * 1024;

interface WireOption {
  id?: string;
  label?: string;
  description?: string;
}

interface WireQuestion {
  id?: string;
  question?: string;
  label?: string;
  type?: string;
  required?: boolean;
  options?: WireOption[];
  minSelections?: number;
  maxSelections?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  placeholder?: string;
}

interface WirePoll extends WireQuestion {
  title?: string;
  legacy?: boolean;
  questions?: WireQuestion[];
  closed?: boolean;
}

interface WireSection {
  title?: string;
  content?: string;
  expanded?: boolean;
}

export interface WireAnnouncement {
  id?: string;
  title?: string;
  content?: string;
  body?: string;
  summary?: string;
  sections?: WireSection[];
  minVersion?: string;
  minAppVersion?: string;
  maxVersion?: string;
  maxAppVersion?: string;
  publishedAt?: string | number;
  startsAt?: string | number;
  expiresAt?: string | number;
  actionUrl?: string;
  url?: string;
  actionText?: string;
  poll?: WirePoll;
}

export interface AnnouncementFeed {
  items?: WireAnnouncement[];
}

export interface CommunityOption {
  id: string;
  label: string;
  description: string;
}

export interface CommunityQuestion {
  id: string;
  question: string;
  type: 'single' | 'multiple' | 'text';
  required: boolean;
  options: CommunityOption[];
  min: number;
  max: number;
  placeholder: string;
}

export interface CommunityPoll {
  id: string;
  question: string;
  legacy: boolean;
  closed: boolean;
  questions: CommunityQuestion[];
  options: CommunityOption[];
}

export interface AnnouncementSection {
  title: string;
  content: string;
  expanded: boolean;
}

export interface Announcement {
  id: string;
  title: string;
  content: string;
  publishedAt: number;
  expiresAt: number;
  actionUrl: string;
  actionText: string;
  summary: string;
  sections: AnnouncementSection[];
  poll?: CommunityPoll;
}

export interface PollAnswer {
  questionId: string;
  text?: string;
  optionIds?: string[];
}

interface PollSubmission {
  announcementId: string;
  pollId: string;
  optionId?: string;
  answers?: PollAnswer[];
}

export interface FeedbackSubmission {
  type: FeedbackType | 'poll';
  message: string;
  appVersion: string;
  contact?: string;
  includeDiagnostics?: boolean;
  announcementId?: string;
  pollId?: string;
  optionId?: string;
  answers?: PollAnswer[];
}

export interface FeedbackReply {
  ok?: boolean;
  error?: string;
  max?: number;
  retryAfter?: number;
}

export interface FeedbackOutcome {
  state: 'accepted' | 'rejected' | 'unknown';
  message: string;
}

export interface VoteReceipt {
  key: string;
  state: 'sent' | 'unknown';
  optionId?: string;
}

export interface CommunityHistory {
  history: Announcement[];
  seen: string[];
  votes: VoteReceipt[];
}

function limited(value: string | undefined, length: number): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  return text.length <= length ? text : '';
}

function timestamp(value?: string | number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  const result = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(result) ? result : 0;
}

function compareVersion(a: string, b: string): number {
  const left = a.split('+', 1)[0].split('-', 2);
  const right = b.split('+', 1)[0].split('-', 2);
  const av = left[0].split('.');
  const bv = right[0].split('.');
  for (let i = 0; i < Math.max(av.length, bv.length); i++) {
    const difference = (Number(av[i]) || 0) - (Number(bv[i]) || 0);
    if (difference) return difference;
  }
  if (!left[1] || !right[1]) return Number(!left[1]) - Number(!right[1]);
  const preA = left[1].split('.');
  const preB = right[1].split('.');
  for (let i = 0; i < Math.min(preA.length, preB.length); i++) {
    if (preA[i] === preB[i]) continue;
    const an = /^\d+$/.test(preA[i]);
    const bn = /^\d+$/.test(preB[i]);
    if (an && bn) {
      const difference = Number(preA[i]) - Number(preB[i]);
      if (difference) return difference;
      continue;
    }
    if (an !== bn) return an ? -1 : 1;
    return preA[i] < preB[i] ? -1 : 1;
  }
  return preA.length - preB.length;
}

function readOptions(raw?: WireOption[]): CommunityOption[] {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 12) return [];
  const seen = new Set<string>();
  const result: CommunityOption[] = [];
  for (const row of raw) {
    const id = limited(row?.id, 120);
    const label = limited(row?.label, 200);
    if (!id || !label || seen.has(id)) return [];
    seen.add(id);
    result.push({ id: id, label: label, description: limited(row.description, 500) });
  }
  return result;
}

function readQuestion(row: WireQuestion, originalId?: string): CommunityQuestion | undefined {
  const id = originalId ?? limited(row?.id, 120);
  const question = limited(row?.question || row?.label, 300);
  const type = row?.type || 'single';
  if (!id || !question || (type !== 'text' && type !== 'single' && type !== 'multiple')) return undefined;
  const required = row.required !== false;
  const options = type === 'text' ? [] : readOptions(row.options);
  const min = type === 'text' ? Number(required) : row.minSelections ?? row.min ?? Number(required);
  const max = type === 'text' ? row.maxLength ?? row.max ?? 600 :
    type === 'single' ? 1 : row.maxSelections ?? row.max ?? options.length;
  if ((type !== 'text' && !options.length) || !Number.isInteger(min) || !Number.isInteger(max) ||
    min < 0 || max < Math.max(1, min) || max > (type === 'text' ? 1200 : options.length)) return undefined;
  return { id: id, question: question, type: type, required: required, options: options,
    min: min, max: max, placeholder: limited(row.placeholder, 200) };
}

export function readPoll(wire?: WirePoll): CommunityPoll | undefined {
  const id = limited(wire?.id, 120);
  if (!wire || !id) return undefined;
  const raw = wire.questions;
  const multiple = Array.isArray(raw);
  const rows = multiple ? raw : [wire];
  if (!rows || !rows.length || rows.length > 8) return undefined;
  const legacy = wire.legacy === true || (!multiple && !wire.type);
  const questions: CommunityQuestion[] = [];
  for (const row of rows) {
    const question = readQuestion(row, multiple ? undefined : 'answer');
    if (!question || questions.some(existing => existing.id === question.id)) return undefined;
    questions.push(question);
  }
  if (legacy && (questions.length !== 1 || questions[0].type !== 'single')) return undefined;
  return { id: id, question: limited(wire.question || wire.title, 300) || questions[0].question,
    legacy: legacy, closed: wire.closed === true, questions: questions,
    options: questions.length === 1 ? questions[0].options : [] };
}

function readSections(rows: WireSection[] | undefined, summary: string): AnnouncementSection[] {
  if (!summary || !Array.isArray(rows) || !rows.length || rows.length > 8) return [];
  const result: AnnouncementSection[] = [];
  let length = summary.length;
  for (const row of rows) {
    const title = limited(row?.title, 160);
    const content = limited(row?.content, 10000);
    if (!title || !content) return [];
    length += title.length + content.length;
    if (length > 20000) return [];
    result.push({ title: title, content: content, expanded: row.expanded === true });
  }
  return result;
}

export function readAnnouncements(wire: AnnouncementFeed | WireAnnouncement[] | WireAnnouncement,
  now = Date.now(), appVersion = '', history = false): Announcement[] {
  const feed = wire as AnnouncementFeed;
  const items = Array.isArray(wire) ? wire : Array.isArray(feed?.items) ? feed.items : [wire as WireAnnouncement];
  const result = new Map<string, Announcement>();
  for (const row of items) {
    const id = limited(row?.id, 120);
    const title = limited(row?.title, 160);
    const content = limited(row?.content ?? row?.body, 20000);
    if (!id || !title || !content) continue;
    const publishedAt = timestamp(row.publishedAt || row.startsAt);
    const expiresAt = timestamp(row.expiresAt);
    const min = limited(row.minVersion || row.minAppVersion, 80);
    const max = limited(row.maxVersion || row.maxAppVersion, 80);
    if (!history && (publishedAt > now || (expiresAt > 0 && expiresAt <= now) ||
      (appVersion && ((min && compareVersion(appVersion, min) < 0) || (max && compareVersion(appVersion, max) > 0))))) {
      continue;
    }
    const summary = limited(row.summary, 2000);
    result.set(id, { id: id, title: title, content: content, publishedAt: publishedAt, expiresAt: expiresAt,
      actionUrl: limited(row.actionUrl || row.url, 2048), actionText: limited(row.actionText, 80),
      summary: summary, sections: readSections(row.sections, summary), poll: readPoll(row.poll) });
  }
  return Array.from(result.values()).sort((a, b) => b.publishedAt - a.publishedAt).slice(0, 50);
}

export function pollAvailable(item: Announcement, live: boolean, now = Date.now()): boolean {
  return live && !!item.poll && !item.poll.closed && (!item.expiresAt || item.expiresAt > now);
}

export function voteKey(id: string, pollId: string): string {
  return JSON.stringify([id, pollId]);
}

export function makeVote(item: Announcement, draft: PollAnswer[], appVersion: string): FeedbackSubmission | undefined {
  const poll = item.poll;
  if (!poll || !pollAvailable(item, true) || draft.length > poll.questions.length) return undefined;
  const answers: PollAnswer[] = [];
  const byId = new Map<string, PollAnswer>();
  for (const answer of draft) {
    if (byId.has(answer.questionId) || !poll.questions.some(question => question.id === answer.questionId)) return undefined;
    byId.set(answer.questionId, answer);
  }
  for (const question of poll.questions) {
    const row = byId.get(question.id);
    if (question.type === 'text') {
      const raw = row?.text ?? '';
      const text = raw.trim();
      if (text.length < question.min || text.length > question.max || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(raw)) return undefined;
      if (text) answers.push({ questionId: question.id, text: text });
    } else {
      const ids = row?.optionIds ?? [];
      if (ids.length < question.min || ids.length > question.max || new Set(ids).size !== ids.length ||
        ids.some(id => !question.options.some(option => option.id === id))) return undefined;
      if (ids.length) answers.push({ questionId: question.id,
        optionIds: question.options.filter(option => ids.includes(option.id)).map(option => option.id) });
    }
  }
  if (!answers.length) return undefined;
  const optionId = poll.legacy ? answers[0].optionIds?.[0] : undefined;
  const payload: FeedbackSubmission = { type: 'poll', message: '', announcementId: item.id, pollId: poll.id,
    optionId: optionId, answers: optionId ? undefined : answers, appVersion: appVersion };
  const encoded: PollSubmission = { announcementId: item.id, pollId: poll.id,
    optionId: payload.optionId, answers: payload.answers };
  payload.message = 'POLL ' + JSON.stringify(encoded);
  return payload.message.length <= 2000 ? payload : undefined;
}

export function feedbackOutcome(status: number, data?: FeedbackReply): FeedbackOutcome {
  if (status >= 200 && status < 300 && data?.ok === true) return { state: 'accepted', message: '提交成功。' };
  if (status === 401 || status === 403 || status === 426) {
    return { state: 'rejected', message: '网关拒绝提交，请核对连接或设备权限。' };
  }
  if (status === 429) {
    const seconds = data?.retryAfter;
    const delay = seconds && Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 3600 ? seconds + ' 秒后' : '稍后';
    return { state: 'rejected', message: '提交过于频繁，请' + delay + '重试。' };
  }
  if (data?.error === 'poll closed' || data?.error === 'poll not found') {
    return { state: 'rejected', message: '投票已结束或已更新，请刷新公告。' };
  }
  if (data?.error === 'collector-message-limit' || data?.error === 'message too long' || data?.error === 'answers too long') {
    const limit = data.max;
    return { state: 'rejected', message: Number.isSafeInteger(limit) && (limit ?? 0) > 0 && (limit ?? 0) <= FEEDBACK_LIMIT ?
      '接收端正文上限为 ' + limit + ' 字符，原文已保留。' : '提交内容超长，原文已保留。' };
  }
  if (status >= 400 && status < 500) {
    return { state: 'rejected', message: status === 413 ? '提交内容超出接收限制，原文已保留。' : '网关拒绝了提交，原文已保留。' };
  }
  return { state: 'unknown', message: '提交结果未确认，内容可能已送达。请核对后再提交。' };
}

export function mergeAnnouncementHistory(previous: Announcement[], next: Announcement[]): Announcement[] {
  const items = new Map<string, Announcement>();
  for (const row of previous) items.set(row.id, row);
  for (const row of next) items.set(row.id, row);
  return Array.from(items.values()).sort((a, b) => b.publishedAt - a.publishedAt).slice(0, 50);
}
