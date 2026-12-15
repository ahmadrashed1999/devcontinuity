import { prisma } from '../db';

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  retryAfterMs: number;
}

/**
 * Database-backed fixed-window rate limit (shared by every web copy). One atomic upsert, so two
 * requests cannot both read the old count. Works on SQLite and Postgres.
 */
export async function checkRateLimit(key: string, limit: number, windowMs: number, now = new Date()): Promise<RateLimitResult> {
  const windowStartMs = Math.floor(now.getTime() / windowMs) * windowMs;
  const windowStart = new Date(windowStartMs);
  const rows = await prisma().$queryRaw<{ count: number | bigint }[]>`
    INSERT INTO "RateLimitBucket" ("key", "windowStart", "count", "updatedAt")
    VALUES (${key}, ${windowStart}, 1, ${now})
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "RateLimitBucket"."windowStart" < ${windowStart} THEN 1 ELSE "RateLimitBucket"."count" + 1 END,
      "windowStart" = CASE WHEN "RateLimitBucket"."windowStart" < ${windowStart} THEN ${windowStart} ELSE "RateLimitBucket"."windowStart" END,
      "updatedAt" = ${now}
    RETURNING "count"
  `;
  const count = Number(rows[0]?.count ?? 0);
  const retryAfterMs = Math.max(0, windowStartMs + windowMs - now.getTime());
  return { allowed: count <= limit, count, limit, retryAfterMs };
}

/** Tests and admin tools: clear one bucket or all buckets under a prefix. */
export async function clearRateLimits(prefix?: string): Promise<void> {
  await prisma().rateLimitBucket.deleteMany({ where: prefix ? { key: { startsWith: prefix } } : {} });
}

/**
 * API rate limits (server mode), per minute. Signed-in callers are counted per API token or person,
 * never per IP: a whole office can share one IP behind its NAT. IPs are counted only before sign-in
 * (sign-in routes and failed authentication), which is what stops token and password guessing.
 */
export const API_LIMITS = {
  /** Sign-in, magic-link and OIDC routes, per IP. */
  public: 120,
  /** Requests whose credentials were missing or wrong, per IP. */
  authFailure: 60,
  /** Connector uploads, per token. */
  ingest: 600,
  /** Remote MCP calls, per token or person. */
  mcp: 300,
  /** Everything else, per token or person. */
  api: 600,
} as const;

export type ApiLimitClass = keyof typeof API_LIMITS;

export function apiLimitClass(action: string, isPublic: boolean): ApiLimitClass {
  if (isPublic) return 'public';
  if (action === 'ingest') return 'ingest';
  if (action === 'mcp') return 'mcp';
  return 'api';
}

/** Checks one bucket; returns a 429 response when the caller is over the limit, otherwise null. */
export async function enforceApiLimit(cls: ApiLimitClass, who: string): Promise<Response | null> {
  const r = await checkRateLimit(`api:${cls}:${who}`, API_LIMITS[cls], 60_000);
  if (r.allowed) return null;
  const retry = Math.max(1, Math.ceil(r.retryAfterMs / 1000));
  return Response.json({ error: `Too many requests. Try again in ${retry} seconds.` }, { status: 429, headers: { 'retry-after': String(retry) } });
}
