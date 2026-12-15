import { prisma } from './db';

export type Presence = 'online' | 'away';

/** Online when the person had session activity within this window; configurable for tests. */
export function presenceTimeoutMs(): number {
  const n = Number(process.env.DEVCONTINUITY_PRESENCE_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 5 * 60_000;
}

export function presenceOf(lastSeenAt: Date | string | null | undefined, now = Date.now(), timeoutMs = presenceTimeoutMs()): Presence {
  if (!lastSeenAt) return 'away';
  const t = lastSeenAt instanceof Date ? lastSeenAt.getTime() : new Date(lastSeenAt).getTime();
  if (!Number.isFinite(t)) return 'away';
  return now - t <= timeoutMs ? 'online' : 'away';
}

export async function presenceForUsers(userIds: string[], now = Date.now()): Promise<Map<string, Presence>> {
  const ids = [...new Set(userIds.filter(Boolean))];
  const out = new Map<string, Presence>();
  if (!ids.length) return out;
  const rows = await prisma().user.findMany({ where: { id: { in: ids } }, select: { id: true, lastSeenAt: true } });
  for (const r of rows) out.set(r.id, presenceOf(r.lastSeenAt, now));
  return out;
}
