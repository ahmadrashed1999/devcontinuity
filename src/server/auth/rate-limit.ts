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
