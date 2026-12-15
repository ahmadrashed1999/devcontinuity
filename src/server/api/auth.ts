import type { NextRequest } from 'next/server';
import { serverMode } from '../config';
import { audit } from '../audit';
import { runWithActor, type Actor } from '../auth/context';
import { authFailureMessage, resolveActorFromRequest } from '../auth/actor';
import { capabilities } from '../auth/permissions';
import { SESSION_COOKIE, clearSessionCookie, createUserSession, deleteUserSession, sessionCookie } from '../auth/sessions';
import { consumeMagicLink, requestMagicLink, sendSmtpMail, smtpConfigured, userForMagicLink } from '../auth/magic';
import { OIDC_COOKIE, OIDC_STATE_TTL_MS, finishOidcLogin, oidcConfigured, safeNext, startOidcLogin } from '../auth/oidc';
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

export function clientIp(req: { headers: Headers }): string {
  const fwd = req.headers.get('x-forwarded-for');
  // The load balancer appends the address it saw; earlier entries are whatever the client sent.
  // shortcut: trusts exactly one proxy (the ALB), add a trusted-hop count if a CDN goes in front.
  if (fwd) return fwd.split(',').pop()!.trim().slice(0, 80) || 'unknown';
  return req.headers.get('x-real-ip')?.trim().slice(0, 80) || 'unknown';
}

function escapeHtml(v: string): string {
  return v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function magicConfirmPage(token: string): string {
  const t = escapeHtml(token.slice(0, 200));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Sign in to DevContinuity</title>
<style>body{font-family:system-ui,sans-serif;background:#0b0b10;color:#e5e7eb;display:grid;place-items:center;min-height:100vh;margin:0}main{text-align:center;padding:2rem}button{font:inherit;padding:.75rem 1.5rem;border-radius:.5rem;border:0;background:#4f46e5;color:#fff;cursor:pointer;min-height:44px}p{margin:.5rem 0 1.25rem}</style></head>
<body><main><h1>Sign in to DevContinuity</h1><p>Press the button to finish signing in.</p><p dir="rtl" lang="ar">اضغط الزر لإكمال تسجيل الدخول.</p>
<form method="post" action="/api/auth/magic/verify"><input type="hidden" name="token" value="${t}"><button type="submit">Sign in · تسجيل الدخول</button></form></main></body></html>`;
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

  // Email magic link: opening the link only shows a button; mail scanners that open links
  // (Safe Links and similar) must not use up the single-use token.
  ['GET', 'auth/magic/verify', async (req) => {
    if (!serverMode()) return redirect('/');
    return new Response(magicConfirmPage(req.nextUrl.searchParams.get('token') ?? ''), {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' },
    });
  }, { action: 'public' }],
  // Email magic link: single-use, 15-minute token, posted by the confirm page.
  ['POST', 'auth/magic/verify', async (req) => {
    if (!serverMode()) return redirect('/');
    const form = await req.formData().catch(() => null);
    const token = typeof form?.get('token') === 'string' ? String(form.get('token')) : '';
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
      const headers = new Headers({ Location: safeNext(result.next) });
      headers.append('Set-Cookie', sessionCookie(session.token, session.expiresAt));
      headers.append('Set-Cookie', oidcStateCookie('', 0));
      return new Response(null, { status: 302, headers });
    } catch {
      return redirect('/signin?error=oidc_failed', oidcStateCookie('', 0));
    }
  }, { action: 'public' }],
];
