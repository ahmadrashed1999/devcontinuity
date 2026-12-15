import { prisma } from '../db';
import { generateApiToken, hashToken, isWellFormedBearer, tokenLast4 } from './crypto';
import type { UserWithMemberships } from './users';

export const API_TOKEN_KINDS = ['user', 'connector', 'agent'] as const;
export type ApiTokenKind = (typeof API_TOKEN_KINDS)[number];

function bad(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

export interface ApiTokenInput {
  name: unknown;
  kind?: unknown;
  expiresAt?: unknown;
}

export interface ApiTokenView {
  id: string;
  userId: string;
  name: string;
  kind: string;
  last4: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
}

export const apiTokenSelect = {
  id: true,
  userId: true,
  name: true,
  kind: true,
  last4: true,
  createdAt: true,
  lastUsedAt: true,
  expiresAt: true,
  revokedAt: true,
} as const;

/** Creates a personal API token. The raw token is returned once and only its SHA-256 is stored. */
export async function createApiToken(userId: string, input: ApiTokenInput): Promise<{ token: string; record: ApiTokenView }> {
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 80) : '';
  if (!name) bad('A token name is required.');
  const kind = input.kind === undefined ? 'user' : String(input.kind);
  if (!(API_TOKEN_KINDS as readonly string[]).includes(kind)) bad('kind must be user, connector or agent.');
  let expiresAt: Date | null = null;
  if (input.expiresAt !== undefined && input.expiresAt !== null && input.expiresAt !== '') {
    const d = new Date(String(input.expiresAt));
    if (Number.isNaN(d.getTime())) bad('Invalid expiry date.');
    if (d.getTime() <= Date.now()) bad('The expiry date must be in the future.');
    expiresAt = d;
  }
  const token = generateApiToken();
  const record = await prisma().apiToken.create({
    data: { userId, name, kind, tokenHash: hashToken(token), last4: tokenLast4(token), expiresAt },
    select: apiTokenSelect,
  });
  return { token, record };
}

export async function listApiTokens(userId: string): Promise<ApiTokenView[]> {
  return prisma().apiToken.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, select: apiTokenSelect });
}

export async function revokeApiToken(id: string, userId?: string): Promise<boolean> {
  const r = await prisma().apiToken.updateMany({
    where: { id, ...(userId ? { userId } : {}), revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return r.count === 1;
}

export type ResolvedApiToken = { tokenId: string; kind: string; user: UserWithMemberships };

/** Validates a bearer token against stored hashes: active, not revoked, not expired, user active. */
export async function resolveApiToken(token: string): Promise<ResolvedApiToken | null> {
  if (!isWellFormedBearer(token)) return null;
  const db = prisma();
  const row = await db.apiToken.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: { include: { memberships: { orderBy: { createdAt: 'asc' } } } } },
  });
  if (!row) return null;
  if (row.revokedAt) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return null;
  if (row.user.status !== 'active') return null;
  const now = new Date();
  await db.apiToken.update({ where: { id: row.id }, data: { lastUsedAt: now } }).catch(() => undefined);
  if (!row.user.lastSeenAt || now.getTime() - row.user.lastSeenAt.getTime() > 30_000) {
    await db.user.update({ where: { id: row.userId }, data: { lastSeenAt: now } }).catch(() => undefined);
  }
  return { tokenId: row.id, kind: row.kind, user: row.user };
}
