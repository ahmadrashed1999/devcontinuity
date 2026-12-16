import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/** Fixes from the Phase 3–6 security review: session visibility, sign-in hardening, webhooks, races. */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-rf-'));
process.env.DEVCONTINUITY_DATA_DIR = path.join(tmp, 'data');
fs.mkdirSync(process.env.DEVCONTINUITY_DATA_DIR, { recursive: true });
const dbFile = path.join(process.env.DEVCONTINUITY_DATA_DIR, 'devcontinuity.db');

beforeAll(async () => {
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: `file:${dbFile.replace(/\\/g, '/')}` },
    stdio: 'ignore',
  });
  const { ensureDb, setSetting } = await import('@/server/db');
  await ensureDb();
  await setSetting('features', { aiOrg: true });
  vi.stubEnv('DEVCONTINUITY_MODE', 'server');
  vi.stubEnv('DEVCONTINUITY_API_TOKEN', 'r'.repeat(64));
  vi.stubEnv('DEVCONTINUITY_VAULT_KEY', Buffer.alloc(32, 9).toString('base64'));
}, 180_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  const { disconnectDb } = await import('@/server/db');
  await disconnectDb();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

let n = 0;
const uniq = (p: string) => `${p}-${++n}-${Date.now().toString(36)}`;

async function call(method: string, p: string, token?: string, body?: unknown) {
  const { NextRequest } = await import('next/server');
  const { dispatch } = await import('@/app/api/[...path]/route');
  return dispatch(
    method,
    new NextRequest(`http://localhost/api/${p}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    { params: Promise.resolve({ path: p.split('?')[0].split('/') }) },
  );
}

describe('session visibility', () => {
  it('members see only their own sessions, managers their department, admins everything', async () => {
    const { prisma } = await import('@/server/db');
    const { inviteUser } = await import('@/server/auth/people');
    const { createApiToken } = await import('@/server/auth/tokens');
    const dept = await prisma().department.create({
      data: { key: uniq('vis'), name: 'Vis', nameAr: 'رؤية' },
    });
    const other = await prisma().department.create({
      data: { key: uniq('vis2'), name: 'Other', nameAr: 'أخرى' },
    });
    const alice = await inviteUser({
      email: `${uniq('alice')}@example.com`,
      memberships: [{ departmentId: dept.id, level: 'member' }],
    });
    const bob = await inviteUser({
      email: `${uniq('bob')}@example.com`,
      memberships: [{ departmentId: dept.id, level: 'viewer' }],
    });
    const carol = await inviteUser({
      email: `${uniq('carol')}@example.com`,
      memberships: [{ departmentId: other.id, level: 'member' }],
    });
    const boss = await inviteUser({
      email: `${uniq('boss')}@example.com`,
      memberships: [{ departmentId: dept.id, level: 'manager' }],
    });
    const tok = async (id: string) => (await createApiToken(id, { name: 't' })).token;
    const [ta, tb, tm] = [await tok(alice.id), await tok(bob.id), await tok(boss.id)];
    const word = `zebrafish${Date.now().toString(36)}`;
    const mk = async (userId: string) => {
      const s = await prisma().session.create({
        data: {
          agent: 'claude-code',
          sourceKey: uniq('src'),
          sourcePath: 'test',
          externalId: uniq('ext'),
          title: `${word} session`,
          userId,
          startedAt: new Date(),
          endedAt: new Date(),
        },
      });
      await prisma().event.create({
        data: {
          sessionId: s.id,
          seq: 1,
          kind: 'user_message',
          role: 'user',
          text: `secret plan ${word}`,
        },
      });
      return s;
    };
    const sa = await mk(alice.id);
    const sb = await mk(bob.id);
    const sc = await mk(carol.id);

    const list = async (t: string) =>
      (
        (await (await call('GET', `sessions?q=${word}`, t)).json()) as {
          rows: { id: string }[];
        }
      ).rows
        .map((r) => r.id)
        .sort();
    expect(await list(ta)).toEqual([sa.id]);
    expect(await list(tm)).toEqual([sa.id, sb.id].sort());
    expect(await list('r'.repeat(64))).toEqual([sa.id, sb.id, sc.id].sort());

    expect((await call('GET', `sessions/${sb.id}`, ta)).status).toBe(404);
    expect((await call('GET', `sessions/${sb.id}/events`, ta)).status).toBe(404);
    expect((await call('GET', `sessions/${sb.id}/export`, ta)).status).toBe(404);
    expect((await call('GET', `sessions/${sa.id}`, ta)).status).toBe(200);
    expect((await call('GET', `sessions/${sc.id}`, tm)).status).toBe(404);
    expect((await call('GET', `resume?sessionId=${sc.id}`, tb)).status).toBe(404);

    const { visibleSessionUserIds } = await import('@/server/auth/visibility');
    expect(await visibleSessionUserIds(undefined)).toBeNull(); // worker / no request context
    expect(await visibleSessionUserIds(null)).toEqual([]);
  });

  it('search only returns visible sessions (raw SQL path)', async () => {
    const { searchEvents } = await import('@/server/search');
    const { ftsIndexSession } = await import('@/server/db');
    const { prisma } = await import('@/server/db');
    const word = `quokka${Date.now().toString(36)}`;
    vi.stubEnv('DEVCONTINUITY_MODE', ''); // SQLite FTS here; the Postgres path is in postgres.test.ts
    try {
      const u1 = await prisma().user.create({
        data: { email: `${uniq('s1')}@example.com`, name: 'S1' },
      });
      const u2 = await prisma().user.create({
        data: { email: `${uniq('s2')}@example.com`, name: 'S2' },
      });
      for (const u of [u1, u2]) {
        const s = await prisma().session.create({
          data: {
            agent: 'codex',
            sourceKey: uniq('src'),
            sourcePath: 'test',
            externalId: uniq('ext'),
            userId: u.id,
            startedAt: new Date(),
            endedAt: new Date(),
          },
        });
        const e = await prisma().event.create({
          data: {
            sessionId: s.id,
            seq: 1,
            kind: 'user_message',
            role: 'user',
            text: `talking about ${word}`,
          },
        });
        void e;
        await ftsIndexSession(s.id);
      }
      const all = await searchEvents(word, {});
      const mine = await searchEvents(word, { userIds: [u1.id] });
      const none = await searchEvents(word, { userIds: [] });
      expect(all.hits).toHaveLength(2);
      expect(mine.hits).toHaveLength(1);
      expect(none.hits).toEqual([]);
    } finally {
      vi.stubEnv('DEVCONTINUITY_MODE', 'server');
    }
  });
});

describe('sign-in hardening', () => {
  it('only redirects to same-site paths', async () => {
    const { safeNext } = await import('@/server/auth/oidc');
    expect(safeNext('/office?x=1')).toBe('/office?x=1');
    for (const bad of ['//evil.com', '/\\evil.com', '/\\/evil.com', 'https://evil.com', '/\nx', '']) expect(safeNext(bad)).toBe('/');
  });

  it('needs a verified email unless the provider is trusted', async () => {
    const { emailClaimTrusted } = await import('@/server/auth/oidc');
    expect(emailClaimTrusted(true, {})).toBe(true);
    expect(emailClaimTrusted('true', {})).toBe(true);
    expect(emailClaimTrusted(false, { DEVCONTINUITY_OIDC_EMAIL_TRUSTED: '1' })).toBe(false);
    expect(emailClaimTrusted(undefined, {})).toBe(false);
    expect(emailClaimTrusted(undefined, { DEVCONTINUITY_OIDC_EMAIL_TRUSTED: '1' })).toBe(true);
  });

  it('takes the client IP the load balancer appended', async () => {
    const { clientIp } = await import('@/server/api/auth');
    expect(
      clientIp({
        headers: new Headers({ 'x-forwarded-for': '1.2.3.4, 10.0.0.9' }),
      }),
    ).toBe('10.0.0.9');
    expect(clientIp({ headers: new Headers() })).toBe('unknown');
  });

  it('opening a magic link does not use it up; posting the form does', async () => {
    vi.stubEnv('DEVCONTINUITY_SMTP_HOST', 'smtp.example.com');
    vi.stubEnv('DEVCONTINUITY_SMTP_FROM', 'dc@example.com');
    const { prisma } = await import('@/server/db');
    const { issueMagicLink } = await import('@/server/auth/magic');
    const user = await prisma().user.create({
      data: { email: `${uniq('magic')}@example.com`, name: 'Magic' },
    });
    const { token } = await issueMagicLink(user.email);
    const { NextRequest } = await import('next/server');
    const { dispatch } = await import('@/app/api/[...path]/route');
    const params = {
      params: Promise.resolve({ path: ['auth', 'magic', 'verify'] }),
    };
    const page = await dispatch('GET', new NextRequest(`http://localhost/api/auth/magic/verify?token=${token}`), params);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('method="post"');
    // no-referrer would make the browser post with Origin: null, which the proxy rejects as cross-origin.
    expect(page.headers.get('referrer-policy')).toBe('same-origin');
    expect(
      (
        await prisma().magicLinkToken.findFirstOrThrow({
          where: { email: user.email },
        })
      ).usedAt,
    ).toBeNull();
    const form = new URLSearchParams({ token });
    const post = await dispatch(
      'POST',
      new NextRequest('http://localhost/api/auth/magic/verify', {
        method: 'POST',
        body: form,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      }),
      params,
    );
    expect(post.status).toBe(302);
    expect(post.headers.get('set-cookie')).toContain('dc_session=');
    const again = await dispatch(
      'POST',
      new NextRequest('http://localhost/api/auth/magic/verify', {
        method: 'POST',
        body: new URLSearchParams({ token }),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      }),
      params,
    );
    expect(again.headers.get('location')).toContain('magic_invalid');
    vi.unstubAllEnvs();
    vi.stubEnv('DEVCONTINUITY_MODE', 'server');
    vi.stubEnv('DEVCONTINUITY_API_TOKEN', 'r'.repeat(64));
    vi.stubEnv('DEVCONTINUITY_VAULT_KEY', Buffer.alloc(32, 9).toString('base64'));
  });
});

describe('webhooks and server-only guards', () => {
  it('accepts only Slack and Teams webhook hosts', async () => {
    const { validateWebhookUrl } = await import('@/server/notify/outbound');
    expect(validateWebhookUrl('https://hooks.slack.com/services/T/B/X', 'slack')).toContain('hooks.slack.com');
    expect(validateWebhookUrl('https://contoso.webhook.office.com/webhookb2/x', 'teams')).toContain('webhook.office.com');
    expect(() => validateWebhookUrl('https://internal.corp/hook', 'slack')).toThrow(/Slack/);
    expect(() => validateWebhookUrl('https://hooks.slack.com.evil.com/x', 'slack')).toThrow();
    expect(() => validateWebhookUrl('https://hooks.slack.com/x', 'teams')).toThrow(/Teams/);
    expect(() => validateWebhookUrl('https://hooks.slack.com:8443/x', 'slack')).toThrow(/port/);
  });

  it('refuses routes that touch the server disk, and every listed route exists', async () => {
    const { LOCAL_DISK_ROUTES, allRoutes } = await import('@/app/api/[...path]/route');
    const known = new Set(allRoutes.map((r) => `${r[0]} ${r[1]}`));
    for (const r of LOCAL_DISK_ROUTES) expect(known.has(r), r).toBe(true);
    const res = await call('PUT', 'projects/x/docs/readme', 'r'.repeat(64), {
      content: 'x',
    });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toMatch(/company server/);
  });

  it('a decision is answered once even when two answers race', async () => {
    const { prisma } = await import('@/server/db');
    const { answerDecision } = await import('@/modules/org/server/engine');
    const d = await prisma().decisionRequest.create({
      data: {
        kind: 'generic',
        title: 'Pick',
        question: 'Pick',
        options: JSON.stringify([{ id: 'yes', label: 'Yes' }]),
      },
    });
    const admin = {
      kind: 'breakglass' as const,
      isAdmin: true,
      label: 'break-glass',
    };
    const results = await Promise.allSettled([answerDecision(d.id, 'yes', undefined, admin), answerDecision(d.id, 'yes', undefined, admin)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      (
        await prisma().decisionRequest.findUniqueOrThrow({
          where: { id: d.id },
        })
      ).status,
    ).toBe('answered');
    const bad = await prisma().decisionRequest.create({
      data: {
        kind: 'generic',
        title: 'Pick',
        question: 'Pick',
        options: JSON.stringify([{ id: 'yes', label: 'Yes' }]),
      },
    });
    await expect(answerDecision(bad.id, 'nope', undefined, admin)).rejects.toThrow(/Invalid answer/);
    expect(
      (
        await prisma().decisionRequest.findUniqueOrThrow({
          where: { id: bad.id },
        })
      ).status,
    ).toBe('pending');
  });
});
