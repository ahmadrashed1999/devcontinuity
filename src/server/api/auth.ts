import type { NextRequest } from 'next/server';
import { serverMode } from '../config';
import { audit } from '../audit';
import { runWithActor, type Actor } from '../auth/context';
import { authFailureMessage, resolveActorFromRequest } from '../auth/actor';
import { capabilities } from '../auth/permissions';
import { SESSION_COOKIE, clearSessionCookie, createUserSession, deleteUserSession, sessionCookie } from '../auth/sessions';
import { consumeMagicLink, requestMagicLink, sendSmtpMail, smtpConfigured, userForMagicLink } from '../auth/magic';
import { OIDC_COOKIE, OIDC_STATE_TTL_MS, finishOidcLogin, oidcConfigured, startOidcLogin } from '../auth/oidc';
import { ensureUserFromIdentity, userActor } from '../auth/users';
import type { Route } from './routes';

const json = (data: unknown, status = 200, cookie?: string) => {
  const res = Response.json(data, { status });
  if (cookie) res.headers.append('Set-Cookie', cookie);
  return res;
};

async function body(req: NextRequest): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function redirect(location: string, cookie?: string): Response {
  const headers = new Headers({ Location: location });
  if (cookie) headers.append('Set-Cookie', cookie);
  return new Response(null, { status: 302, headers });
}

function oidcStateCookie(value: string, maxAgeSeconds: number): string {
  return `${OIDC_COOKIE}=${maxAgeSeconds > 0 ? value : ''}; Path=/api/auth/oidc; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.max(0, maxAgeSeconds)}`;
}

function clientIp(req: NextRequest): string {
  const fwd = req.headers.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]!.trim().slice(0, 80);
  return req.headers.get('x-real-ip')?.trim().slice(0, 80) || 'unknown';
}

export const authRoutes: Route[] = [
  // Which sign-in methods are configured. Public: reveals no secrets or users.
  ['GET', 'auth/methods', async () => json({
    mode: serverMode() ? 'server' : 'personal',
    alb: !!process.env.DEVCONTINUITY_ALB_ARN?.trim(),
    oidc: oidcConfigured(),
    magicLink: smtpConfigured(),
  }), { action: 'public' }],

  // Who am I (and what may I do). Usable by the shell and by scripts.
  ['GET', 'auth/me', async (req) => {
    if (!serverMode()) {
      const owner: Actor = { kind: 'personal', isAdmin: true, label: 'owner' };
      return json({ mode: 'personal', authenticated: true, user: { email: 'owner', name: 'Owner', isAdmin: true, personal: true }, permissions: capabilities(owner) });
    }
    const result = await resolveActorFromRequest(req);
    if (!result.actor) return json({ mode: 'server', authenticated: false, reason: result.reason, error: authFailureMessage(result.reason), permissions: capabilities(null) });
    const a = result.actor;
    const user = a.kind === 'user'
      ? { id: a.userId, email: a.email, name: a.name, isAdmin: a.isAdmin, breakglass: false }
      : a.kind === 'breakglass'
        ? { id: null, email: 'break-glass', name: 'Break-glass admin', isAdmin: true, breakglass: true }
        : a.kind === 'run'
          ? { id: null, email: 'run-scoped', name: 'Isolated run', isAdmin: false, breakglass: false, runId: a.runId }
          : { id: null, email: 'owner', name: 'Owner', isAdmin: true, breakglass: false };
    return json({ mode: 'server', authenticated: true, authSource: a.authSource, user, permissions: capabilities(a) });
  }, { action: 'public' }],

  // Sign out: delete the app-managed session and clear the cookie.
  ['POST', 'auth/signout', async (req) => {
    const token = req.cookies.get(SESSION_COOKIE)?.value;
    if (token) await deleteUserSession(token);
    if (serverMode()) {
      const actor = await resolveActorFromRequest(req);
      if (actor.actor) await runWithActor(actor.actor, () => audit('owner', 'auth.signout', actor.actor!.userId ?? null));
    }
    return json({ ok: true }, 200, clearSessionCookie());
  }, { action: 'public' }],

  // Email magic link: request (always the same response whether or not the email exists).
  ['POST', 'auth/magic/request', async (req) => {
    if (!serverMode()) return json({ error: 'Sign-in is only used in server mode.' }, 400);
    const b = await body(req);
    const baseUrl = process.env.DEVCONTINUITY_PUBLIC_URL?.trim().replace(/\/+$/, '') || req.nextUrl.origin;
    const result = await requestMagicLink({
      email: b.email,
      ip: clientIp(req),
      baseUrl,
      send: async (msg) => {
        await sendSmtpMail(msg);
      },
    });
    return json(result.body, result.status);
  }, { action: 'public' }],

  // Email magic link: single-use, 15-minute token in the query string.
  ['GET', 'auth/magic/verify', async (req) => {
    if (!serverMode()) return redirect('/');
    const token = req.nextUrl.searchParams.get('token') ?? '';
    const consumed = await consumeMagicLink(token);
    if (!consumed.ok) return redirect('/signin?error=magic_invalid');
    const id = await userForMagicLink(consumed.email);
    if (!id.ok) return redirect(`/signin?error=${id.reason === 'disabled' ? 'disabled' : 'not_invited'}`);
    const session = await createUserSession(id.user.id, req.headers.get('user-agent') ?? undefined);
    const actor = userActor(id.user, { authSource: 'magic' });
    await runWithActor(actor, () => audit(actor.email ?? actor.label, 'auth.signin.magic', id.user.id));
    return redirect('/', sessionCookie(session.token, session.expiresAt));
  }, { action: 'public' }],

  // App-level OIDC (Entra ID, Okta, Google Workspace): start with PKCE + state + nonce.
  ['GET', 'auth/oidc/start', async (req) => {
    if (!serverMode()) return redirect('/');
    if (!oidcConfigured()) return redirect('/signin?error=oidc_not_configured');
    try {
      const { url, stateCookie } = await startOidcLogin(req);
      return redirect(url, oidcStateCookie(stateCookie, Math.floor(OIDC_STATE_TTL_MS / 1000)));
    } catch {
      return redirect('/signin?error=oidc_failed');
    }
  }, { action: 'public' }],

  ['GET', 'auth/oidc/callback', async (req) => {
    if (!serverMode()) return redirect('/');
    const stateCookie = req.cookies.get(OIDC_COOKIE)?.value;
    try {
      const result = await finishOidcLogin(req.nextUrl, stateCookie);
      const id = await ensureUserFromIdentity({ email: result.email, name: result.name });
      if (!id.ok) return redirect(`/signin?error=${id.reason === 'disabled' ? 'disabled' : id.reason === 'invalid_email' ? 'oidc_failed' : 'not_invited'}`, oidcStateCookie('', 0));
      const session = await createUserSession(id.user.id, req.headers.get('user-agent') ?? undefined);
      const actor = userActor(id.user, { authSource: 'oidc' });
      await runWithActor(actor, () => audit(actor.email ?? actor.label, 'auth.signin.oidc', id.user.id));
      const headers = new Headers({ Location: result.next.startsWith('/') && !result.next.startsWith('//') ? result.next : '/' });
      headers.append('Set-Cookie', sessionCookie(session.token, session.expiresAt));
      headers.append('Set-Cookie', oidcStateCookie('', 0));
      return new Response(null, { status: 302, headers });
    } catch {
      return redirect('/signin?error=oidc_failed', oidcStateCookie('', 0));
    }
  }, { action: 'public' }],
];
