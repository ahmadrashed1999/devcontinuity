import { serverMode } from '../config';
import { prisma } from '../db';
import { currentActor, type Actor } from './context';

/**
 * Who may read which agent sessions (transcripts) in server mode:
 *  - admins, company-wide managers, break-glass and the personal owner: every session;
 *  - a department manager: their own sessions and those of people in the departments they manage;
 *  - everyone else (members, viewers, run tokens): only their own sessions.
 * Ask threads follow the same rule (ChatThread.userId).
 * Returns null for "all sessions", otherwise the user ids whose sessions are visible.
 */
export async function visibleSessionUserIds(actor: Actor | undefined | null = currentActor()): Promise<string[] | null> {
  if (!serverMode()) return null;
  // undefined = no request context (worker, scheduler): internal code sees everything; null = unknown caller.
  if (actor === undefined) return null;
  if (!actor) return [];
  if (actor.kind === 'personal' || actor.kind === 'breakglass' || actor.kind === 'system' || actor.isAdmin) return null;
  if (actor.kind !== 'user' || !actor.userId) return [];
  const memberships = actor.memberships ?? [];
  if (memberships.some((m) => m.departmentId === null && (m.level === 'admin' || m.level === 'manager'))) return null;
  const managed = memberships.filter((m) => m.departmentId && (m.level === 'manager' || m.level === 'admin')).map((m) => m.departmentId as string);
  if (!managed.length) return [actor.userId];
  const people = await prisma().membership.findMany({ where: { departmentId: { in: managed } }, select: { userId: true } });
  return [...new Set([actor.userId, ...people.map((p) => p.userId)])];
}

/** Prisma filter for Session queries: {} when everything is visible. */
export async function sessionVisibilityWhere(actor?: Actor | null): Promise<{ userId?: { in: string[] } }> {
  const ids = await visibleSessionUserIds(actor === undefined ? currentActor() : actor);
  return ids === null ? {} : { userId: { in: ids } };
}

/** Throws 404 (not 403, so ids are not confirmed) when the session is not visible to the actor. */
export async function assertSessionVisible(sessionId: string | null | undefined, actor?: Actor | null): Promise<void> {
  if (!sessionId) return;
  const ids = await visibleSessionUserIds(actor === undefined ? currentActor() : actor);
  if (ids === null) return;
  const s = await prisma().session.findUnique({ where: { id: sessionId }, select: { userId: true } });
  if (!s || !s.userId || !ids.includes(s.userId)) throw Object.assign(new Error('Session not found.'), { status: 404 });
}
