import type { Actor } from './auth/context';
import { parseJson, prisma } from './db';
import { paginateArray, pageQuery, type Page } from './pagination';

export interface InboxWorkItem {
  id: string;
  title: string;
  description: string | null;
  roleKey: string | null;
  departmentId: string | null;
  orderId: string | null;
  status: string;
  result: string | null;
  stage: 'work' | 'review';
  feedback: string[];
  updatedAt: string;
}

export interface InboxDecision {
  id: string;
  kind: string;
  title: string;
  question: string;
  context: string | null;
  options: string;
  recommendation: string | null;
  risk: string | null;
  orderId: string | null;
  workItemId: string | null;
  fromRoleKey: string | null;
  status: string;
  createdAt: string;
}

export interface InboxMentionRow {
  id: string;
  threadId: string | null;
  messageId: string | null;
  snippet: string | null;
  createdAt: string;
  readAt: string | null;
}

export interface InboxCounts {
  decisions: number;
  reviews: number;
  tasks: number;
  mentions: number;
  total: number;
}

export interface InboxData {
  counts: InboxCounts;
  decisions: Page<InboxDecision>;
  reviews: Page<InboxWorkItem>;
  tasks: Page<InboxWorkItem>;
  mentions: Page<InboxMentionRow>;
}

export function emptyInbox(): InboxData {
  const counts: InboxCounts = { decisions: 0, reviews: 0, tasks: 0, mentions: 0, total: 0 };
  return { counts, decisions: { rows: [], nextCursor: null }, reviews: { rows: [], nextCursor: null }, tasks: { rows: [], nextCursor: null }, mentions: { rows: [], nextCursor: null } };
}

export async function getInboxCounts(userId: string | undefined | null): Promise<InboxCounts> {
  if (!userId) return { decisions: 0, reviews: 0, tasks: 0, mentions: 0, total: 0 };
  const db = prisma();
  const [decisions, waiting, mentions] = await Promise.all([
    db.decisionRequest.count({ where: { status: 'pending', assigneeUserId: userId } }),
    db.workItem.findMany({ where: { status: 'waiting_human', assigneeUserId: userId, kind: 'task' }, select: { evidence: true } }),
    db.inboxMention.count({ where: { userId, readAt: null } }),
  ]);
  let reviews = 0;
  let tasks = 0;
  for (const w of waiting) {
    const ev = parseJson<{ humanStage?: string }>(w.evidence, {});
    if (ev.humanStage === 'review') reviews++;
    else tasks++;
  }
  return { decisions, reviews, tasks, mentions, total: decisions + reviews + tasks + mentions };
}

/**
 * The signed-in person's inbox: assigned decisions, human reviews and tasks, and @mentions. Every
 * list is cursor-paginated (limit, cursor query params), and the counts are for the shell badge.
 */
export async function getInbox(actor: Actor | null | undefined, query: { limit?: number; cursor?: string } = {}): Promise<InboxData> {
  if (!actor || actor.kind !== 'user' || !actor.userId) return emptyInbox();
  const userId = actor.userId;
  const db = prisma();
  const counts = await getInboxCounts(userId);
  const limit = Math.min(Math.max(query.limit && query.limit > 0 ? Math.floor(query.limit) : 20, 1), 100);
  const [decisions, waiting, mentions] = await Promise.all([
    db.decisionRequest.findMany({ where: { status: 'pending', assigneeUserId: userId }, orderBy: { createdAt: 'desc' }, take: 500 }),
    db.workItem.findMany({ where: { status: 'waiting_human', assigneeUserId: userId, kind: 'task' }, orderBy: { updatedAt: 'desc' }, take: 500 }),
    db.inboxMention.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 500 }),
  ]);
  const allReviews: InboxWorkItem[] = [];
  const allTasks: InboxWorkItem[] = [];
  for (const w of waiting) {
    const ev = parseJson<{ humanStage?: string; feedback?: string[] }>(w.evidence, {});
    const row: InboxWorkItem = {
      id: w.id,
      title: w.title,
      description: w.description,
      roleKey: w.roleKey,
      departmentId: w.departmentId,
      orderId: w.orderId,
      status: w.status,
      result: w.result ? w.result.slice(0, 4000) : null,
      stage: ev.humanStage === 'review' ? 'review' : 'work',
      feedback: Array.isArray(ev.feedback) ? ev.feedback.slice(-20) : [],
      updatedAt: w.updatedAt.toISOString(),
    };
    if (row.stage === 'review') allReviews.push(row);
    else allTasks.push(row);
  }
  const decisionRows: InboxDecision[] = decisions.map((d) => ({
    id: d.id,
    kind: d.kind,
    title: d.title,
    question: d.question,
    context: d.context,
    options: d.options,
    recommendation: d.recommendation,
    risk: d.risk,
    orderId: d.orderId,
    workItemId: d.workItemId,
    fromRoleKey: d.fromRoleKey,
    status: d.status,
    createdAt: d.createdAt.toISOString(),
  }));
  const mentionRows: InboxMentionRow[] = mentions.map((m) => ({
    id: m.id,
    threadId: m.threadId,
    messageId: m.messageId,
    snippet: m.snippet,
    createdAt: m.createdAt.toISOString(),
    readAt: m.readAt?.toISOString() ?? null,
  }));
  return {
    counts,
    decisions: paginateArray(decisionRows, { limit, cursor: query.cursor }),
    reviews: paginateArray(allReviews, { limit, cursor: query.cursor }),
    tasks: paginateArray(allTasks, { limit, cursor: query.cursor }),
    mentions: paginateArray(mentionRows, { limit, cursor: query.cursor }),
  };
}

export { pageQuery };
