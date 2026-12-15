import { hashToken, randomToken } from '../auth/crypto';
import type { Actor } from '../auth/context';
import { prisma } from '../db';

export const RUN_TOKEN_PREFIX = 'dcrun_';
export const RUN_TOKEN_TTL_MS = 2 * 60 * 60_000;

export function generateRunToken(): string {
  return `${RUN_TOKEN_PREFIX}${randomToken(32)}`;
}

/** Creates a run-scoped token; only its SHA-256 is stored on the Run, with an expiry. */
export async function issueRunToken(runId: string, ttlMs = RUN_TOKEN_TTL_MS): Promise<{ token: string; expiresAt: Date }> {
  const token = generateRunToken();
  const expiresAt = new Date(Date.now() + ttlMs);
  await prisma().run.update({ where: { id: runId }, data: { tokenHash: hashToken(token), tokenExpiresAt: expiresAt } });
  return { token, expiresAt };
}

export async function resolveRunToken(token: string): Promise<Actor | null> {
  if (!token.startsWith(RUN_TOKEN_PREFIX)) return null;
  const run = await prisma().run.findUnique({ where: { tokenHash: hashToken(token) }, select: { id: true, workItemId: true, status: true, tokenExpiresAt: true } });
  if (!run || run.status !== 'running') return null;
  if (!run.tokenExpiresAt || run.tokenExpiresAt.getTime() <= Date.now()) return null;
  return { kind: 'run', isAdmin: false, label: `run:${run.id}`, runId: run.id, workItemId: run.workItemId ?? null, authSource: 'run' };
}

/** Expires the run's token immediately (called when the run ends, is cancelled or the kill switch fires). */
export async function revokeRunToken(runId: string): Promise<void> {
  await prisma().run.updateMany({ where: { id: runId }, data: { tokenExpiresAt: new Date(Date.now() - 1000) } }).catch(() => undefined);
}
