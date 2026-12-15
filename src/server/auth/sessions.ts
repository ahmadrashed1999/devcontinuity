import { prisma } from '../db';
import { generateSessionToken, hashToken, isWellFormedSession } from './crypto';

export const SESSION_COOKIE = 'dc_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60_000;

export async function createUserSession(userId: string, userAgent?: string | null): Promise<{ token: string; expiresAt: Date }> {
  const token = generateSessionToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await prisma().userSession.create({
    data: {
      id: hashToken(token),
      userId,
      expiresAt,
      userAgent: userAgent ? userAgent.slice(0, 300) : null,
    },
  });
  return { token, expiresAt };
}

export type ResolvedSession = NonNullable<Awaited<ReturnType<typeof findSession>>>;

async function findSession(token: string) {
  if (!isWellFormedSession(token)) return null;
  const db = prisma();
  const session = await db.userSession.findUnique({
    where: { id: hashToken(token) },
    include: { user: { include: { memberships: { orderBy: { createdAt: 'asc' } } } } },
  });
  if (!session) return null;
  if (session.expiresAt.getTime() <= Date.now()) return null;
  if (session.user.status !== 'active') return null;
  return session;
}

/** Resolves a cookie value to its session and active user; updates lastUsedAt/lastSeenAt. */
export async function resolveSession(token: string): Promise<ResolvedSession | null> {
  const session = await findSession(token);
  if (!session) return null;
  const now = new Date();
  const db = prisma();
  await db.userSession.update({ where: { id: session.id }, data: { lastUsedAt: now } }).catch(() => undefined);
  if (!session.user.lastSeenAt || now.getTime() - session.user.lastSeenAt.getTime() > 30_000) {
    await db.user.update({ where: { id: session.userId }, data: { lastSeenAt: now } }).catch(() => undefined);
  }
  return { ...session, lastUsedAt: now };
}

/** Deletes the session row; returns how many were removed (0 or 1). */
export async function deleteUserSession(token: string): Promise<number> {
  if (!isWellFormedSession(token)) return 0;
  const r = await prisma().userSession.deleteMany({ where: { id: hashToken(token) } });
  return r.count;
}

export function sessionCookie(token: string, expiresAt: Date): string {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}
