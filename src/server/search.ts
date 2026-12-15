import { serverMode } from './config';
import { FTS_KINDS_SQL, ensureDb, prisma } from './db';

export interface SearchHit {
  eventId: number;
  sessionId: string;
  seq: number;
  kind: string;
  toolName: string | null;
  timestamp: string | null;
  snippet: string;
  sessionTitle: string | null;
  agent: string;
  projectId: string | null;
  projectName: string | null;
}

/** Turns free text into a safe FTS5 query: each term is quoted (so user input can never be parsed as FTS syntax) and prefix-matched. */
export function toFtsQuery(input: string): string {
  const terms = input
    .replace(/["'`*^():{}[\]<>]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .slice(0, 12);
  return terms.map((t) => `"${t}"*`).join(' ');
}

/** Postgres variant of toFtsQuery: each term becomes a quoted, prefix-matched lexeme joined with AND. */
export function toTsQuery(input: string): string {
  const terms = input
    .replace(/["'`*^():{}[\]<>&|!\\]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 0)
    .slice(0, 12);
  return terms.map((t) => `'${t}':*`).join(' & ');
}

export function asIso(v: unknown): string | null {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'bigint') return new Date(Number(v)).toISOString();
  if (typeof v === 'number') return new Date(v).toISOString();
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export async function searchEvents(q: string, opts: { projectId?: string; agent?: string; kinds?: string[]; sessionId?: string; limit?: number; offset?: number; userIds?: string[] | null } = {}): Promise<{ hits: SearchHit[]; total: number; query: string }> {
  await ensureDb();
  const pg = serverMode();
  const fts = pg ? toTsQuery(q) : toFtsQuery(q);
  if (!fts) return { hits: [], total: 0, query: fts };
  const params: unknown[] = [fts];
  const ph = () => (pg ? `$${params.length}` : '?');
  // The Postgres condition must match the expression index in prisma/postgres/migrations exactly.
  const where: string[] = [pg ? `to_tsvector('simple', e."text") @@ to_tsquery('simple', $1) AND e."text" IS NOT NULL AND e."kind" IN (${FTS_KINDS_SQL})` : 'event_fts MATCH ?'];
  if (opts.projectId) {
    params.push(opts.projectId);
    where.push(`s."projectId" = ${ph()}`);
  }
  if (opts.sessionId) {
    params.push(opts.sessionId);
    where.push(`e."sessionId" = ${ph()}`);
  }
  if (opts.userIds) {
    // Server mode visibility: only sessions of these users (see auth/visibility.ts).
    if (!opts.userIds.length) where.push('1 = 0');
    else where.push(`s."userId" IN (${opts.userIds.map((id) => (params.push(id), ph())).join(', ')})`);
  }
  if (opts.agent) {
    params.push(opts.agent);
    where.push(`s."agent" = ${ph()}`);
  }
  const kinds = (opts.kinds ?? []).filter((k) => /^[a-z_]+$/.test(k));
  if (kinds.length) where.push(`e."kind" IN (${kinds.map((k) => `'${k}'`).join(',')})`);
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  const joins = 'JOIN "Session" s ON s."id" = e."sessionId" LEFT JOIN "Project" p ON p."id" = s."projectId"';
  const from = pg ? `FROM "Event" e ${joins}` : `FROM event_fts JOIN "Event" e ON e."id" = event_fts.rowid ${joins}`;
  const snippet = pg ? `ts_headline('simple', e."text", to_tsquery('simple', $1), 'StartSel=[[, StopSel=]], MaxWords=28, MinWords=8, MaxFragments=1, FragmentDelimiter=" … "')` : `snippet(event_fts, 0, '[[', ']]', ' … ', 28)`;
  const rank = pg ? `ts_rank(to_tsvector('simple', e."text"), to_tsquery('simple', $1)) DESC` : 'rank';
  const db = prisma();
  const rows = await db.$queryRawUnsafe<Record<string, unknown>[]>(
    `SELECT e."id" AS "eventId", e."sessionId" AS "sessionId", e."seq" AS "seq", e."kind" AS "kind", e."toolName" AS "toolName", e."timestamp" AS "timestamp", ${snippet} AS "snippet", s."title" AS "sessionTitle", s."agent" AS "agent", s."projectId" AS "projectId", p."name" AS "projectName" ${from} WHERE ${where.join(' AND ')} ORDER BY ${rank} LIMIT ${limit} OFFSET ${offset}`,
    ...params,
  );
  const count = await db.$queryRawUnsafe<{ c: bigint | number }[]>(`SELECT count(*) AS c FROM (SELECT 1 ${from} WHERE ${where.join(' AND ')} LIMIT 5000) t`, ...params);
  return {
    query: fts,
    total: Number(count[0]?.c ?? 0),
    hits: rows.map((r) => ({
      eventId: Number(r.eventId),
      sessionId: String(r.sessionId),
      seq: Number(r.seq),
      kind: String(r.kind),
      toolName: (r.toolName as string) ?? null,
      timestamp: asIso(r.timestamp),
      snippet: String(r.snippet ?? ''),
      sessionTitle: (r.sessionTitle as string) ?? null,
      agent: String(r.agent),
      projectId: (r.projectId as string) ?? null,
      projectName: (r.projectName as string) ?? null,
    })),
  };
}

/** Global search: transcript content (FTS) plus projects, sessions and tasks by name. */
export async function globalSearch(q: string, opts: { projectId?: string; agent?: string; kinds?: string[]; limit?: number; offset?: number; userIds?: string[] | null } = {}) {
  const term = q.trim();
  if (!term) return { events: { hits: [], total: 0, query: '' }, projects: [], sessions: [], tasks: [], knowledge: [] };
  const db = prisma();
  const [events, projects, sessions, tasks, knowledge] = await Promise.all([
    searchEvents(term, opts),
    db.project.findMany({ where: { OR: [{ name: { contains: term } }, { rootPath: { contains: term } }] }, take: 10, select: { id: true, name: true, rootPath: true, slug: true } }),
    db.session.findMany({ where: { projectId: opts.projectId, ...(opts.userIds ? { userId: { in: opts.userIds } } : {}), OR: [{ title: { contains: term } }, { externalId: { contains: term } }] }, take: 15, orderBy: { endedAt: 'desc' }, select: { id: true, title: true, agent: true, endedAt: true, projectId: true } }),
    db.task.findMany({ where: { projectId: opts.projectId, OR: [{ title: { contains: term } }, { description: { contains: term } }] }, take: 15, orderBy: { occurredAt: 'desc' }, select: { id: true, title: true, status: true, projectId: true, sessionId: true } }),
    db.knowledgeItem.findMany({ where: { projectId: opts.projectId, OR: [{ title: { contains: term } }, { body: { contains: term } }] }, take: 10, select: { id: true, title: true, kind: true, projectId: true } }),
  ]);
  return { events, projects, sessions, tasks, knowledge };
}
