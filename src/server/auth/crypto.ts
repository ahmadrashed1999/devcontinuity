import crypto from 'node:crypto';

/** 32 random bytes, URL-safe. Used for session cookies, magic links and API tokens. */
export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** SHA-256 hex digest: what we store for session ids, magic links and API tokens. */
export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function constantTimeEqual(a: string | undefined | null, b: string | undefined | null): boolean {
  if (!a || !b) return false;
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

const SESSION_RE = /^[A-Za-z0-9_-]{32,128}$/;
const BEARER_RE = /^[A-Za-z0-9._~+/=-]{20,500}$/;
export const API_TOKEN_PREFIX = 'dcpat_';

export function isWellFormedSession(token: string | undefined | null): boolean {
  return !!token && SESSION_RE.test(token);
}

export function isWellFormedBearer(token: string | undefined | null): boolean {
  return !!token && BEARER_RE.test(token);
}

export function generateSessionToken(): string {
  return randomToken(32);
}

export function generateMagicToken(): string {
  return randomToken(32);
}

export function generateApiToken(): string {
  return `${API_TOKEN_PREFIX}${randomToken(32)}`;
}

export function tokenLast4(token: string): string {
  return token.slice(-4);
}
