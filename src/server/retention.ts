import { audit } from './audit';
import { ftsRemoveSession, getSetting, prisma, setSetting } from './db';

/**
 * Data retention. Every value is a number of days, or null to keep forever (the default, so nothing
 * is ever removed until an admin chooses a period). The worker applies it under a lock, in batches,
 * so one pass never holds a long transaction on the large Event table.
 */
export interface Retention {
  /** Session transcripts: the session row, its events and file operations. */
  eventsDays: number | null;
  /** Finished agent runs (logs and output). */
  runsDays: number | null;
  /** Audit trail. Records of deleted people are always kept. */
  auditDays: number | null;
  /** In-app notifications and delivered or failed outbound notifications. */
  notificationsDays: number | null;
}

export const RETENTION_KEYS = ['eventsDays', 'runsDays', 'auditDays', 'notificationsDays'] as const;
const DEFAULT: Retention = { eventsDays: null, runsDays: null, auditDays: null, notificationsDays: null };
/** Audit actions that retention never removes. */
export const KEPT_AUDIT_ACTIONS = ['people.data_deleted', 'retention.changed'];

export async function getRetention(): Promise<Retention> {
  return { ...DEFAULT, ...(await getSetting<Partial<Retention>>('retention', {})) };
}

/** Validates a partial update: each key is null (keep forever) or a whole number of days, 1 to 3650. */
export async function setRetention(input: unknown): Promise<Retention> {
  if (!input || typeof input !== 'object') throw Object.assign(new Error('Send retention settings as an object.'), { status: 400 });
  const next = await getRetention();
  for (const k of RETENTION_KEYS) {
    if (!(k in input)) continue;
    const v = (input as Record<string, unknown>)[k];
    if (v !== null && !(typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 3650)) throw Object.assign(new Error(`${k} must be empty (keep forever) or a whole number of days from 1 to 3650.`), { status: 400 });
    next[k] = v as number | null;
  }
  await setSetting('retention', next);
  await audit('owner', 'retention.changed', null, next);
  return next;
}

const EVENT_BATCH = 5000;

/** Removes one session with its events in batches (the Event table can hold millions of rows). */
export async function deleteSessionFully(sessionId: string): Promise<number> {
  const db = prisma();
  await ftsRemoveSession(sessionId);
  let events = 0;
  for (;;) {
    const n = await db.$executeRaw`DELETE FROM "Event" WHERE "id" IN (SELECT "id" FROM "Event" WHERE "sessionId" = ${sessionId} LIMIT ${EVENT_BATCH})`;
    events += n;
    if (n < EVENT_BATCH) break;
  }
  await db.session.deleteMany({ where: { id: sessionId } });
  return events;
}

const cutoff = (days: number, now: Date) => new Date(now.getTime() - days * 86400_000);

export interface RetentionResult {
  sessions: number;
  events: number;
  runs: number;
  audit: number;
  notifications: number;
  /** true when the session limit was reached and more old sessions remain for the next pass. */
  more: boolean;
}

/** One retention pass. `maxSessions` bounds the work so a pass stays short; the next tick continues. */
export async function applyRetention(opts: { now?: Date; maxSessions?: number } = {}): Promise<RetentionResult> {
  const now = opts.now ?? new Date();
  const max = opts.maxSessions ?? 200;
  const r = await getRetention();
  const db = prisma();
  const out: RetentionResult = { sessions: 0, events: 0, runs: 0, audit: 0, notifications: 0, more: false };

  if (r.eventsDays) {
    const before = cutoff(r.eventsDays, now);
    const old = await db.session.findMany({ where: { OR: [{ endedAt: { lt: before } }, { endedAt: null, importedAt: { lt: before } }] }, select: { id: true }, take: max + 1 });
    out.more = old.length > max;
    for (const s of old.slice(0, max)) {
      out.events += await deleteSessionFully(s.id);
      out.sessions++;
    }
  }
  if (r.runsDays) out.runs = (await db.run.deleteMany({ where: { status: { not: 'running' }, startedAt: { lt: cutoff(r.runsDays, now) } } })).count;
  if (r.auditDays) out.audit = (await db.auditEvent.deleteMany({ where: { at: { lt: cutoff(r.auditDays, now) }, action: { notIn: KEPT_AUDIT_ACTIONS } } })).count;
  if (r.notificationsDays) {
    const before = cutoff(r.notificationsDays, now);
    out.notifications = (await db.notification.deleteMany({ where: { at: { lt: before } } })).count;
    out.notifications += (await db.outboundNotification.deleteMany({ where: { createdAt: { lt: before }, status: { in: ['sent', 'failed'] } } })).count;
    out.notifications += (await db.inboxMention.deleteMany({ where: { createdAt: { lt: before }, readAt: { not: null } } })).count;
  }

  // Housekeeping that needs no setting: expired sign-in material and stale rate-limit buckets.
  const dayAgo = new Date(now.getTime() - 86400_000);
  await db.rateLimitBucket.deleteMany({ where: { updatedAt: { lt: dayAgo } } });
  await db.magicLinkToken.deleteMany({ where: { expiresAt: { lt: dayAgo } } });
  await db.userSession.deleteMany({ where: { expiresAt: { lt: now } } });

  if (out.sessions || out.runs || out.audit || out.notifications) await audit('system', 'retention.applied', null, out);
  return out;
}
