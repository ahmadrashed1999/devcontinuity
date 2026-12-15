import crypto from 'node:crypto';
import { getMasterKey } from '../security/vault';

/**
 * App-level OIDC sign-in (for deployments without the load balancer's OIDC), using the maintained
 * openid-client library. Authorization Code flow with PKCE (S256), state and nonce checks.
 * Loaded with dynamic import() so personal mode never pays for it.
 * Config: DEVCONTINUITY_OIDC_ISSUER, DEVCONTINUITY_OIDC_CLIENT_ID, DEVCONTINUITY_OIDC_CLIENT_SECRET.
 */

export const OIDC_COOKIE = 'dc_oidc';
export const OIDC_STATE_TTL_MS = 10 * 60_000;
export const OIDC_CALLBACK_PATH = '/api/auth/oidc/callback';

export function oidcConfigured(): boolean {
  return !!process.env.DEVCONTINUITY_OIDC_ISSUER?.trim() && !!process.env.DEVCONTINUITY_OIDC_CLIENT_ID?.trim();
}

export function oidcRedirectUri(origin: string): string {
  return process.env.DEVCONTINUITY_OIDC_REDIRECT_URI?.trim() || new URL(OIDC_CALLBACK_PATH, origin).toString();
}

export interface OidcState {
  state: string;
  nonce: string;
  verifier: string;
  next: string;
  iat: number;
}

/** A same-site path only: rejects //host, /\\host (browsers read "\\" as "/") and control characters. */
export function safeNext(next: unknown): string {
  const v = typeof next === 'string' ? next : '';
  return /^\/(?![\/\\])[^\\\x00-\x1f]*$/.test(v) && v.length <= 500 ? v : '/';
}

/**
 * Only verified emails sign people in, or anyone who can set an unverified email at the identity
 * provider could take over that account. Providers that never send email_verified (Entra ID) need
 * DEVCONTINUITY_OIDC_EMAIL_TRUSTED=1, set only for a single-tenant issuer whose emails admins control.
 */
export function emailClaimTrusted(verified: unknown, env: Record<string, string | undefined> = process.env): boolean {
  if (verified === true || verified === 'true') return true;
  if (verified === undefined || verified === null) return env.DEVCONTINUITY_OIDC_EMAIL_TRUSTED === '1';
  return false;
}

function stateKey(key?: Buffer): Buffer {
  return key ?? getMasterKey();
}

export function sealOidcState(data: Omit<OidcState, 'iat'>, key?: Buffer, now = Date.now()): string {
  const full: OidcState = { ...data, next: safeNext(data.next), iat: now };
  const payload = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', stateKey(key)).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

/** Opens a signed state cookie; null for tampering, wrong key, missing fields or age > 10 minutes. */
export function openOidcState(cookie: string | undefined | null, key?: Buffer, now = Date.now()): OidcState | null {
  if (!cookie || cookie.length > 4000) return null;
  const parts = cookie.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac('sha256', stateKey(key)).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const obj = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Partial<OidcState>;
    if (typeof obj.state !== 'string' || typeof obj.nonce !== 'string' || typeof obj.verifier !== 'string' || typeof obj.iat !== 'number') return null;
    if (obj.iat > now + 60_000 || now - obj.iat > OIDC_STATE_TTL_MS) return null;
    return { state: obj.state, nonce: obj.nonce, verifier: obj.verifier, next: safeNext(obj.next), iat: obj.iat };
  } catch {
    return null;
  }
}

type OidcModule = typeof import('openid-client');
const g = globalThis as unknown as { __dcOidc?: { key: string; config: Promise<import('openid-client').Configuration> } };

async function oidcLibrary(): Promise<OidcModule> {
  return import('openid-client');
}

async function oidcConfig() {
  const issuer = process.env.DEVCONTINUITY_OIDC_ISSUER?.trim();
  const clientId = process.env.DEVCONTINUITY_OIDC_CLIENT_ID?.trim();
  const secret = process.env.DEVCONTINUITY_OIDC_CLIENT_SECRET?.trim() || undefined;
  if (!issuer || !clientId) throw new Error('OIDC sign-in is not configured.');
  const key = `${issuer}|${clientId}`;
  if (!g.__dcOidc || g.__dcOidc.key !== key) {
    const lib = await oidcLibrary();
    const config = lib.discovery(new URL(issuer), clientId, secret);
    g.__dcOidc = { key, config };
  }
  return g.__dcOidc.config;
}

export async function startOidcLogin(req: { nextUrl: URL; headers: Headers }): Promise<{ url: string; stateCookie: string }> {
  const lib = await oidcLibrary();
  const config = await oidcConfig();
  const verifier = lib.randomPKCECodeVerifier();
  const challenge = await lib.calculatePKCECodeChallenge(verifier);
  const state = lib.randomState();
  const nonce = lib.randomNonce();
  const origin = process.env.DEVCONTINUITY_PUBLIC_URL?.trim().replace(/\/+$/, '') || req.nextUrl.origin;
  const redirectUri = oidcRedirectUri(origin);
  const next = safeNext(req.nextUrl.searchParams.get('next'));
  const url = lib.buildAuthorizationUrl(config, {
    redirect_uri: redirectUri,
    scope: 'openid email profile',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    nonce,
  });
  return { url: url.toString(), stateCookie: sealOidcState({ state, nonce, verifier, next }) };
}

/** Validates state/nonce/PKCE through openid-client and returns the verified email and display name. */
export async function finishOidcLogin(currentUrl: URL, stateCookie: string | undefined): Promise<{ email: string; name?: string; next: string }> {
  const state = openOidcState(stateCookie);
  if (!state) throw new Error('Invalid or expired sign-in state.');
  const lib = await oidcLibrary();
  const config = await oidcConfig();
  const tokens = await lib.authorizationCodeGrant(config, currentUrl, {
    pkceCodeVerifier: state.verifier,
    expectedState: state.state,
    expectedNonce: state.nonce,
  });
  const claims = tokens.claims();
  const email = typeof claims?.email === 'string' ? claims.email : undefined;
  if (!email) throw new Error('The identity provider did not return an email address.');
  if (!emailClaimTrusted(claims?.email_verified)) throw new Error('The identity provider did not confirm this email address (email_verified). Ask an admin to check the sign-in settings.');
  const name = typeof claims?.name === 'string' ? claims.name : undefined;
  return { email, name, next: state.next };
}
