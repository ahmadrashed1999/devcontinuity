import { prisma } from '../db';
import type { Actor } from './context';

export function normalizeEmail(raw: unknown): string {
  return String(raw ?? '').trim().toLowerCase();
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email: string): boolean {
  return email.length <= 254 && EMAIL_RE.test(email);
}

export function adminEmails(): string[] {
  return (process.env.DEVCONTINUITY_ADMIN_EMAILS ?? '')
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
}

export function allowedDomains(): string[] {
  return (process.env.DEVCONTINUITY_ALLOWED_DOMAINS ?? '')
    .split(',')
    .map((x) => x.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
}

/** Whether an unknown email may get an account on its first sign-in. Admin emails can always bootstrap. */
export function allowAutoJoin(email: string): boolean {
  const e = normalizeEmail(email);
  if (!isValidEmail(e)) return false;
  if (adminEmails().includes(e)) return true;
  if (process.env.DEVCONTINUITY_AUTO_JOIN?.trim() === '1') return true;
  const domain = e.slice(e.lastIndexOf('@') + 1);
  return allowedDomains().includes(domain);
}

const userInclude = { memberships: { orderBy: { createdAt: 'asc' as const } } };

export async function loadUser(userId: string) {
  return prisma().user.findUnique({ where: { id: userId }, include: userInclude });
}

export type UserWithMemberships = NonNullable<Awaited<ReturnType<typeof loadUser>>>;

export type IdentityResult =
  | { ok: true; user: UserWithMemberships; created: boolean }
  | { ok: false; reason: 'not_invited' | 'disabled' | 'invalid_email' };

/**
 * Finds the User for an email from a verified identity (load balancer OIDC, app OIDC or magic
 * link) and creates it on first sign-in only when auto-join is allowed (or the email is listed in
 * DEVCONTINUITY_ADMIN_EMAILS). The first admin becomes isAdmin on first sign-in.
 */
export async function ensureUserFromIdentity(input: { email: unknown; name?: unknown }): Promise<IdentityResult> {
  const email = normalizeEmail(input.email);
  if (!isValidEmail(email)) return { ok: false, reason: 'invalid_email' };
  const rawName = typeof input.name === 'string' ? input.name.trim().slice(0, 120) : '';
  const fallbackName = email.slice(0, email.indexOf('@')) || email;
  const db = prisma();
  const existing = await db.user.findUnique({ where: { email }, include: userInclude });
  if (existing) {
    if (existing.status !== 'active') return { ok: false, reason: 'disabled' };
    const firstSignIn = !existing.lastSeenAt;
    const promote = firstSignIn && !existing.isAdmin && adminEmails().includes(email);
    const updated = await db.user.update({
      where: { id: existing.id },
      data: { lastSeenAt: new Date(), ...(promote ? { isAdmin: true } : {}), ...(rawName ? {} : {}) },
      include: userInclude,
    });
    if (promote) {
      const companyAdmin = updated.memberships.some((m) => m.departmentId === null && m.level === 'admin');
      if (!companyAdmin) {
        const row = await db.membership.create({ data: { userId: updated.id, departmentId: null, level: 'admin' } });
        updated.memberships.push(row);
      }
    }
    return { ok: true, user: updated, created: false };
  }
  if (!allowAutoJoin(email)) return { ok: false, reason: 'not_invited' };
  const isAdmin = adminEmails().includes(email);
  try {
    const user = await db.$transaction(async (tx) => {
      const created = await tx.user.create({ data: { email, name: rawName || fallbackName, isAdmin, lastSeenAt: new Date() } });
      await tx.membership.create({ data: { userId: created.id, departmentId: null, level: isAdmin ? 'admin' : 'member' } });
      return tx.user.findUniqueOrThrow({ where: { id: created.id }, include: userInclude });
    });
    return { ok: true, user, created: true };
  } catch {
    // Another copy created the user between our find and create.
    const raced = await db.user.findUnique({ where: { email }, include: userInclude });
    if (raced && raced.status === 'active') return { ok: true, user: raced, created: false };
    if (raced) return { ok: false, reason: 'disabled' };
    return { ok: false, reason: 'not_invited' };
  }
}

export function userActor(user: UserWithMemberships, extra: Partial<Actor> = {}): Actor {
  return {
    kind: 'user',
    isAdmin: user.isAdmin,
    label: user.email,
    userId: user.id,
    email: user.email,
    name: user.name,
    memberships: user.memberships.map((m) => ({ id: m.id, departmentId: m.departmentId, level: m.level })),
    ...extra,
  };
}
