import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextResponse, type NextRequest } from 'next/server';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const COOKIE = 'dc_token';

let cached: string | undefined;
/** Same token file as src/server/config.ts apiToken(); kept self-contained so the proxy bundle stays small. */
function apiToken(): string {
  if (cached) return cached;
  // Server mode: the token comes from the environment (AWS Secrets Manager), shared by every web copy.
  const fromEnv = process.env.DEVCONTINUITY_API_TOKEN?.trim();
  if (fromEnv) return (cached = fromEnv);
  const dir = process.env.DEVCONTINUITY_DATA_DIR?.trim() || (process.env.DEVCONTINUITY_PACKAGED === '1' ? path.join(os.homedir(), '.devcontinuity') : path.join(process.cwd(), 'data'));
  const file = path.join(dir, '.api-token');
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    if (/^[a-f0-9]{48,}$/.test(t)) return (cached = t);
  } catch {
    /* first run */
  }
  fs.mkdirSync(dir, { recursive: true });
  const t = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(file, t, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    return (cached = t);
  } catch {
    // Another process created it first.
    return (cached = fs.readFileSync(file, 'utf8').trim());
  }
}

function same(a: string | undefined | null, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/**
 * Local-only protection for every request:
 * - Only localhost Host headers are served (blocks DNS-rebinding and LAN access).
 * - API calls need the local token: an HttpOnly SameSite=Strict cookie (set when the UI loads)
 *   or "Authorization: Bearer <token>" for CLI/scripts. Cross-origin API calls are rejected.
 */
// ---- Cloudflare Access verification for remote (phone) access ----
let jwks: { keys: (crypto.JsonWebKey & { kid?: string })[]; at: number } | undefined;
async function accessKeys(team: string) {
  if (jwks && Date.now() - jwks.at < 3600_000) return jwks.keys;
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error('Cannot load Cloudflare Access keys.');
  jwks = { keys: ((await res.json()) as { keys: (crypto.JsonWebKey & { kid?: string })[] }).keys, at: Date.now() };
  return jwks.keys;
}

/** Verifies the Cf-Access-Jwt-Assertion header (RS256, audience, issuer, expiry). */
async function verifyAccess(req: NextRequest): Promise<boolean> {
  const team = process.env.CF_ACCESS_TEAM_DOMAIN?.trim();
  const aud = process.env.CF_ACCESS_AUD?.trim();
  const jwt = req.headers.get('cf-access-jwt-assertion');
  if (!team || !aud || !jwt) return false;
  const [h, p, s] = jwt.split('.');
  if (!h || !p || !s) return false;
  try {
    const header = JSON.parse(Buffer.from(h, 'base64url').toString()) as { alg: string; kid: string };
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString()) as { aud: string | string[]; iss: string; exp: number };
    if (header.alg !== 'RS256') return false;
    const key = (await accessKeys(team)).find((k) => k.kid === header.kid);
    if (!key) return false;
    const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), crypto.createPublicKey({ key, format: 'jwk' }), Buffer.from(s, 'base64url'));
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    return ok && auds.includes(aud) && payload.iss === `https://${team}` && payload.exp * 1000 > Date.now();
  } catch {
    return false;
  }
}

// ---- AWS Application Load Balancer OIDC verification for server mode ----
const albKeys = new Map<string, crypto.KeyObject>();

/**
 * Verifies the x-amzn-oidc-data header the ALB adds after the company's single sign-on (ES256,
 * signed by the configured load balancer, not expired). Returns the user's claims, or null.
 */
export async function verifyAlbOidc(header: string | null, albArn: string, fetchKey: (url: string) => Promise<string> = defaultFetchKey): Promise<Record<string, unknown> | null> {
  const [h, p, s] = (header ?? '').split('.');
  if (!h || !p || !s) return null;
  try {
    const head = JSON.parse(Buffer.from(h, 'base64url').toString()) as { alg?: string; kid?: string; signer?: string; exp?: number };
    if (head.alg !== 'ES256' || head.signer !== albArn || !head.kid || !/^[a-zA-Z0-9-]{1,128}$/.test(head.kid)) return null;
    const region = albArn.split(':')[3];
    if (!region || !/^[a-z0-9-]+$/.test(region)) return null;
    let key = albKeys.get(head.kid);
    if (!key) {
      key = crypto.createPublicKey(await fetchKey(`https://public-keys.auth.elb.${region}.amazonaws.com/${head.kid}`));
      albKeys.set(head.kid, key);
    }
    // ALB tokens may carry base64 padding; Buffer's base64url decoder accepts it.
    const ok = crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString()) as Record<string, unknown> & { exp?: number };
    const exp = head.exp ?? claims.exp;
    return ok && typeof exp === 'number' && exp * 1000 > Date.now() ? claims : null;
  } catch {
    return null;
  }
}

async function defaultFetchKey(url: string): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error('Cannot load the load balancer key.');
  return res.text();
}

const SESSION_COOKIE = 'dc_session';
const sessionWellFormed = (v: string | undefined) => !!v && /^[A-Za-z0-9_-]{32,128}$/.test(v);
const bearerWellFormed = (v: string | undefined) => !!v && /^[A-Za-z0-9._~+/=-]{20,500}$/.test(v);

/**
 * Server mode (DEVCONTINUITY_MODE=server):
 * - Only the host names in DEVCONTINUITY_PUBLIC_HOST are served (localhost only if listed there).
 * - /api/health is open for the load balancer's health checks.
 * - /signin and /api/auth/* are public (sign-in itself: ALB OIDC, app OIDC, email magic link).
 * - Browsers are signed in by the ALB (OIDC with the company's identity provider) when
 *   DEVCONTINUITY_ALB_ARN is set; the proxy verifies the header and forwards the email/name in
 *   internal x-dc-alb-* headers. API clients send a bearer token; browsers send the dc_session
 *   cookie. The proxy only checks that a session cookie or bearer token is present and
 *   well-formed; the API router resolves it against the database and checks permissions.
 * - Without DEVCONTINUITY_ALB_ARN (docker compose on a laptop) a listed localhost gets the
 *   break-glass token cookie, as in personal mode.
 */
async function serverProxy(req: NextRequest, host: string, hostname: string): Promise<NextResponse> {
  const path = req.nextUrl.pathname;
  if (path === '/api/health') return NextResponse.next();
  const allowed = (process.env.DEVCONTINUITY_PUBLIC_HOST ?? '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
  if (!allowed.includes(hostname)) return new NextResponse('Unknown host name. Set DEVCONTINUITY_PUBLIC_HOST.', { status: 403 });
  const token = apiToken();
  const albArn = process.env.DEVCONTINUITY_ALB_ARN?.trim();
  const claims = albArn ? await verifyAlbOidc(req.headers.get('x-amzn-oidc-data'), albArn) : null;
  const signedIn = !!claims;
  const localDev = !albArn && LOCAL_HOSTS.has(hostname);
  // When app-level sign-in (OIDC or email magic links) is configured, localhost uses it too;
  // only an unconfigured local install (docker compose) falls back to the break-glass cookie.
  const appSignIn = !!(process.env.DEVCONTINUITY_OIDC_ISSUER?.trim() || process.env.DEVCONTINUITY_SMTP_HOST?.trim());
  const localDevBreakglass = localDev && !appSignIn;
  const headers = new Headers(req.headers);
  headers.delete('x-dc-remote');
  headers.delete('x-dc-alb-email');
  headers.delete('x-dc-alb-name');
  headers.delete('x-dc-pathname');
  headers.set('x-dc-pathname', req.nextUrl.pathname + req.nextUrl.search);
  if (claims) {
    // Same rule as app-level OIDC (src/server/auth/oidc.ts emailClaimTrusted): only verified emails.
    const verified = claims.email_verified;
    const trusted = verified === true || verified === 'true' || ((verified === undefined || verified === null) && process.env.DEVCONTINUITY_OIDC_EMAIL_TRUSTED === '1');
    const email = trusted && typeof claims.email === 'string' ? claims.email.trim().toLowerCase().slice(0, 254) : '';
    const name = typeof claims.name === 'string' ? claims.name.trim().slice(0, 120) : '';
    if (email) {
      headers.set('x-dc-alb-email', email);
      if (name) headers.set('x-dc-alb-name', name);
    }
  }
  const publicAuth = path === '/signin' || path.startsWith('/api/auth/');
  if (path.startsWith('/api/')) {
    const origin = req.headers.get('origin');
    if (origin) {
      let ok = false;
      try {
        ok = new URL(origin).host.toLowerCase() === host;
      } catch {
        ok = false;
      }
      if (!ok) return NextResponse.json({ error: 'Cross-origin request rejected.' }, { status: 403 });
    }
    if (publicAuth) return NextResponse.next({ request: { headers } });
    const auth = req.headers.get('authorization');
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;
    const sessionOk = sessionWellFormed(req.cookies.get(SESSION_COOKIE)?.value);
    const bearerOk = bearerWellFormed(bearer);
    // Exporters that cannot send headers (Gemini CLI) carry the token in the path of ingest/otlp endpoints.
    const pathToken = path.match(/^\/api\/(?:ingest|otlp)\/t\/([^/]+)(?:\/|$)/)?.[1];
    const pathTokenOk = !!pathToken && bearerWellFormed(decodeURIComponent(pathToken));
    const tokenCookieOk = localDevBreakglass && same(req.cookies.get(COOKIE)?.value, token);
    if (!signedIn && !sessionOk && !bearerOk && !tokenCookieOk && !pathTokenOk) return NextResponse.json({ error: 'Unauthorized. Sign in, or send an API token.' }, { status: 401 });
    return NextResponse.next({ request: { headers } });
  }
  if (path === '/signin') return NextResponse.next({ request: { headers } });
  if (signedIn) return NextResponse.next({ request: { headers } });
  if (sessionWellFormed(req.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next({ request: { headers } });
  if (localDevBreakglass) {
    const res = NextResponse.next({ request: { headers } });
    if (!same(req.cookies.get(COOKIE)?.value, token)) res.cookies.set(COOKIE, token, { httpOnly: true, sameSite: 'strict', path: '/', secure: false });
    return res;
  }
  if (albArn) return new NextResponse('Sign-in required. Open DevContinuity through the company load balancer.', { status: 401 });
  const url = new URL('/signin', req.nextUrl.origin);
  url.searchParams.set('next', req.nextUrl.pathname + req.nextUrl.search);
  return NextResponse.redirect(url);
}

export async function proxy(req: NextRequest) {
  const host = (req.headers.get('host') ?? '').toLowerCase();
  if (process.env.DEVCONTINUITY_MODE?.trim() === 'server') return serverProxy(req, host, host.replace(/:\d+$/, ''));
  const hostname = host.replace(/:\d+$/, '');
  const local = LOCAL_HOSTS.has(hostname);
  // The read-only public demo (DEVCONTINUITY_DEMO=1) is served on any host name; the API route refuses every write.
  const demo = process.env.DEVCONTINUITY_DEMO === '1';
  if (!local && !demo) {
    const hosts = (process.env.DEVCONTINUITY_REMOTE_HOSTS ?? '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
    if (process.env.DEVCONTINUITY_ALLOW_REMOTE !== '1' || !hosts.includes(hostname)) return new NextResponse('DevContinuity only accepts local requests (open it via http://localhost).', { status: 403 });
    if (!(await verifyAccess(req))) return new NextResponse('Remote access requires a valid Cloudflare Access login.', { status: 403 });
  }
  const token = apiToken();
  const headers = new Headers(req.headers);
  headers.delete('x-dc-remote');
  headers.delete('x-dc-alb-email');
  headers.delete('x-dc-alb-name');
  headers.delete('x-dc-pathname');
  if (!local) headers.set('x-dc-remote', '1');
  if (req.nextUrl.pathname.startsWith('/api/')) {
    const origin = req.headers.get('origin');
    if (origin) {
      let ok = false;
      try {
        ok = new URL(origin).host.toLowerCase() === host;
      } catch {
        ok = false;
      }
      if (!ok) return NextResponse.json({ error: 'Cross-origin request rejected.' }, { status: 403 });
    }
    const auth = req.headers.get('authorization');
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;
    // Telemetry exporters that cannot send headers (Gemini CLI) put the token in the path instead.
    const pathToken = local ? req.nextUrl.pathname.match(/^\/api\/(?:otlp|ingest)\/t\/([a-f0-9]+)(?:\/|$)/)?.[1] : undefined;
    if (!same(req.cookies.get(COOKIE)?.value, token) && !same(bearer, token) && !same(pathToken, token)) return NextResponse.json({ error: 'Unauthorized. Open the DevContinuity UI first, or send the local API token.' }, { status: 401 });
    return NextResponse.next({ request: { headers } });
  }
  const res = NextResponse.next({ request: { headers } });
  const secure = demo ? req.headers.get('x-forwarded-proto') === 'https' || req.nextUrl.protocol === 'https:' : !local;
  if (!same(req.cookies.get(COOKIE)?.value, token)) res.cookies.set(COOKIE, token, { httpOnly: true, sameSite: 'strict', path: '/', secure });
  return res;
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
