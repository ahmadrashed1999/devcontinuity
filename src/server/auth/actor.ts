import type { NextRequest } from 'next/server';
import { apiToken, serverMode } from '../config';
import { constantTimeEqual } from './crypto';
import { RUN_TOKEN_PREFIX, resolveRunToken } from '../runs/tokens';
import { SESSION_COOKIE, resolveSession } from './sessions';
import { resolveApiToken } from './tokens';
import { ensureUserFromIdentity, userActor } from './users';
import type { Actor } from './context';

export const ALB_EMAIL_HEADER = 'x-dc-alb-email';
export const ALB_NAME_HEADER = 'x-dc-alb-name';

export type AuthFailureReason = 'unauthenticated' | 'invalid_token' | 'not_invited' | 'disabled' | 'invalid_email';

export type AuthResult = { actor: Actor; reason?: undefined } | { actor: null; reason: AuthFailureReason };

export interface AuthInput {
  bearer?: string;
  sessionToken?: string;
  tokenCookie?: string;
  albEmail?: string;
  albName?: string;
  userAgent?: string;
}

/**
 * Resolves a server-mode request to one Actor:
 *  - Authorization: Bearer <DEVCONTINUITY_API_TOKEN> = break-glass admin token
 *  - Authorization: Bearer <personal ApiToken> = that user (and token, for the audit trail)
 *  - dc_session cookie = hashed UserSession in the database
 *  - dc_token cookie = break-glass admin on a listed localhost (docker compose)
 *  - verified x-amzn-oidc-data -> DC_ALB_* headers set by the proxy = company single sign-on
 */
export async function authenticate(input: AuthInput): Promise<AuthResult> {
  const bearer = input.bearer?.trim();
  if (bearer) {
    if (bearer.startsWith(RUN_TOKEN_PREFIX)) {
      const runActor = await resolveRunToken(bearer);
      return runActor ? { actor: runActor } : { actor: null, reason: 'invalid_token' };
    }
    if (constantTimeEqual(bearer, apiToken())) return { actor: { kind: 'breakglass', isAdmin: true, label: 'break-glass', authSource: 'token' } };
    const resolved = await resolveApiToken(bearer);
    if (resolved) return { actor: userActor(resolved.user, { authSource: 'token', tokenId: resolved.tokenId, tokenKind: resolved.kind }) };
    return { actor: null, reason: 'invalid_token' };
  }
  if (input.sessionToken) {
    const session = await resolveSession(input.sessionToken);
    if (session) return { actor: userActor(session.user, { authSource: 'session', sessionHash: session.id }) };
    // An expired/revoked session falls through to the load balancer sign-in if present.
  }
  if (input.tokenCookie && constantTimeEqual(input.tokenCookie, apiToken())) {
    return { actor: { kind: 'breakglass', isAdmin: true, label: 'break-glass', authSource: 'session' } };
  }
  if (input.albEmail) {
    const id = await ensureUserFromIdentity({ email: input.albEmail, name: input.albName });
    if (id.ok) return { actor: userActor(id.user, { authSource: 'alb' }) };
    return { actor: null, reason: id.reason === 'disabled' ? 'disabled' : id.reason === 'invalid_email' ? 'invalid_email' : 'not_invited' };
  }
  return { actor: null, reason: 'unauthenticated' };
}

export function authFailureMessage(reason: AuthFailureReason | undefined): string {
  if (reason === 'not_invited') return 'Ask an admin to invite you to this DevContinuity company.';
  if (reason === 'disabled') return 'Your account is disabled. Ask an admin to enable it.';
  if (reason === 'invalid_token') return 'Invalid or expired API token.';
  return 'Unauthorized. Sign in, or send an API token.';
}

export function authFailureStatus(reason: AuthFailureReason | undefined): number {
  return reason === 'not_invited' || reason === 'disabled' ? 403 : 401;
}

export async function resolveActorFromRequest(req: NextRequest, opts: { pathToken?: string | null } = {}): Promise<AuthResult> {
  if (!serverMode()) return { actor: { kind: 'personal', isAdmin: true, label: 'owner' } };
  const auth = req.headers.get('authorization');
  const headerBearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;
  const bearer = headerBearer ?? opts.pathToken ?? undefined;
  return authenticate({
    bearer,
    sessionToken: req.cookies.get(SESSION_COOKIE)?.value,
    tokenCookie: req.cookies.get('dc_token')?.value,
    albEmail: req.headers.get(ALB_EMAIL_HEADER) ?? undefined,
    albName: req.headers.get(ALB_NAME_HEADER) ?? undefined,
    userAgent: req.headers.get('user-agent') ?? undefined,
  });
}

export async function resolveActorFromServerHeaders(
  cookieStore: { get(name: string): { value: string } | undefined },
  headerStore: { get(name: string): string | null },
): Promise<AuthResult> {
  if (!serverMode()) return { actor: { kind: 'personal', isAdmin: true, label: 'owner' } };
  return authenticate({
    sessionToken: cookieStore.get(SESSION_COOKIE)?.value,
    tokenCookie: cookieStore.get('dc_token')?.value,
    albEmail: headerStore.get(ALB_EMAIL_HEADER) ?? undefined,
    albName: headerStore.get(ALB_NAME_HEADER) ?? undefined,
    userAgent: headerStore.get('user-agent') ?? undefined,
  });
}
