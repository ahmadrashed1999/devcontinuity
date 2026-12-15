import crypto from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Server-mode request security in src/proxy.ts: host allow-list, ALB single sign-on, API token, health check. */

const ARN = 'arn:aws:elasticloadbalancing:eu-west-1:123456789012:loadbalancer/app/dc/abc';
const TOKEN = 'a'.repeat(64);
const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

function albToken(opts: { signer?: string; exp?: number; key?: crypto.KeyObject } = {}) {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const exp = opts.exp ?? Math.floor(Date.now() / 1000) + 60;
  const head = b64({ alg: 'ES256', kid: 'key-1', signer: opts.signer ?? ARN, exp });
  const body = b64({ sub: 'u1', email: 'dana@example.com', exp });
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key: opts.key ?? privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `${head}.${body}.${sig}`;
}

function req(path: string, host: string, headers: Record<string, string> = {}) {
  return new NextRequest(`https://${host}${path}`, { headers: { host, ...headers } });
}

beforeEach(() => {
  vi.stubEnv('DEVCONTINUITY_MODE', 'server');
  vi.stubEnv('DEVCONTINUITY_PUBLIC_HOST', 'ai.example.com');
  vi.stubEnv('DEVCONTINUITY_API_TOKEN', TOKEN);
  vi.stubEnv('DEVCONTINUITY_ALB_ARN', ARN);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === 'https://public-keys.auth.elb.eu-west-1.amazonaws.com/key-1' ? new Response(pem) : new Response('no', { status: 404 }))));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('ALB OIDC header', () => {
  it('accepts a token signed for this load balancer and rejects the rest', async () => {
    const { verifyAlbOidc } = await import('@/proxy');
    const fetchKey = async () => pem;
    expect(await verifyAlbOidc(albToken(), ARN, fetchKey)).toMatchObject({ email: 'dana@example.com' });
    expect(await verifyAlbOidc(albToken({ signer: `${ARN}x` }), ARN, fetchKey)).toBeNull();
    expect(await verifyAlbOidc(albToken({ exp: Math.floor(Date.now() / 1000) - 5 }), ARN, fetchKey)).toBeNull();
    expect(await verifyAlbOidc(albToken({ key: crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey }), ARN, fetchKey)).toBeNull();
    expect(await verifyAlbOidc('not.a.jwt', ARN, fetchKey)).toBeNull();
    expect(await verifyAlbOidc(null, ARN, fetchKey)).toBeNull();
  });
});

describe('server-mode proxy', () => {
  it('serves the health check on any host without sign-in', async () => {
    const { proxy } = await import('@/proxy');
    expect((await proxy(req('/api/health', '10.0.1.23:3210'))).status).toBe(200);
  });

  it('refuses unknown host names, including localhost sent through the load balancer', async () => {
    const { proxy } = await import('@/proxy');
    expect((await proxy(req('/', 'evil.example.com'))).status).toBe(403);
    expect((await proxy(req('/', 'localhost', { 'x-amzn-oidc-data': albToken() }))).status).toBe(403);
  });

  it('needs the ALB sign-in for pages and never hands out the API token', async () => {
    const { proxy } = await import('@/proxy');
    const anon = await proxy(req('/', 'ai.example.com'));
    expect(anon.status).toBe(401);
    const signed = await proxy(req('/', 'ai.example.com', { 'x-amzn-oidc-data': albToken() }));
    expect(signed.status).toBe(200);
    expect(signed.cookies.get('dc_token')).toBeUndefined();
  });

  it('accepts API calls with the sign-in or the bearer token only', async () => {
    const { proxy } = await import('@/proxy');
    expect((await proxy(req('/api/sessions', 'ai.example.com'))).status).toBe(401);
    expect((await proxy(req('/api/sessions', 'ai.example.com', { authorization: `Bearer ${TOKEN}` }))).status).toBe(200);
    expect((await proxy(req('/api/sessions', 'ai.example.com', { authorization: `Bearer ${'b'.repeat(64)}` }))).status).toBe(401);
    expect((await proxy(req('/api/sessions', 'ai.example.com', { 'x-amzn-oidc-data': albToken() }))).status).toBe(200);
    expect((await proxy(req('/api/sessions', 'ai.example.com', { 'x-amzn-oidc-data': albToken(), origin: 'https://evil.example.com' }))).status).toBe(403);
  });

  it('without a load balancer, a listed localhost works like personal mode (docker compose)', async () => {
    vi.stubEnv('DEVCONTINUITY_ALB_ARN', '');
    vi.stubEnv('DEVCONTINUITY_PUBLIC_HOST', 'localhost');
    const { proxy } = await import('@/proxy');
    const page = await proxy(req('/', 'localhost:3210'));
    expect(page.status).toBe(200);
    expect(page.cookies.get('dc_token')?.value).toBe(TOKEN);
    expect((await proxy(req('/api/sessions', 'localhost:3210'))).status).toBe(401);
    expect((await proxy(req('/api/sessions', 'localhost:3210', { cookie: `dc_token=${TOKEN}` }))).status).toBe(200);
  });
});

describe('server-mode vault key', () => {
  it('uses the shared key from the environment and refuses a missing or short one', async () => {
    vi.resetModules();
    vi.stubEnv('DEVCONTINUITY_VAULT_KEY', '');
    await expect(import('@/server/security/vault').then((m) => m.getMasterKey())).rejects.toThrow(/DEVCONTINUITY_VAULT_KEY/);
    vi.resetModules();
    vi.stubEnv('DEVCONTINUITY_VAULT_KEY', Buffer.alloc(16).toString('base64'));
    await expect(import('@/server/security/vault').then((m) => m.getMasterKey())).rejects.toThrow(/32 bytes/);
    vi.resetModules();
    const key = crypto.randomBytes(32);
    vi.stubEnv('DEVCONTINUITY_VAULT_KEY', key.toString('base64'));
    const vault = await import('@/server/security/vault');
    expect(vault.getMasterKey().equals(key)).toBe(true);
    expect(vault.decrypt(vault.encrypt('sk-test'), key)).toBe('sk-test');
  });
});
