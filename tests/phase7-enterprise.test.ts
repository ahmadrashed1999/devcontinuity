import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/** Phase 7: retention, per-person export and delete, rate limits, structured logs, budgets, vault rekey. */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-p7-'));
process.env.DEVCONTINUITY_DATA_DIR = path.join(tmp, 'data');
fs.mkdirSync(process.env.DEVCONTINUITY_DATA_DIR, { recursive: true });
const dbFile = path.join(process.env.DEVCONTINUITY_DATA_DIR, 'devcontinuity.db');
const KEY = Buffer.alloc(32, 7).toString('base64');

beforeAll(async () => {
  execSync('npx prisma migrate deploy', { env: { ...process.env, DATABASE_URL: `file:${dbFile.replace(/\\/g, '/')}` }, stdio: 'ignore' });
  const { ensureDb } = await import('@/server/db');
  await ensureDb();
  vi.stubEnv('DEVCONTINUITY_MODE', 'server');
  vi.stubEnv('DEVCONTINUITY_API_TOKEN', 'p'.repeat(64));
  vi.stubEnv('DEVCONTINUITY_VAULT_KEY', KEY);
}, 180_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  const { disconnectDb } = await import('@/server/db');
  await disconnectDb();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

let n = 0;
const uniq = (p: string) => `${p}-${++n}-${Date.now().toString(36)}`;
const daysAgo = (d: number) => new Date(Date.now() - d * 86400_000);

async function call(method: string, p: string, token?: string, headers: Record<string, string> = {}) {
  const { NextRequest } = await import('next/server');
  const { dispatch } = await import('@/app/api/[...path]/route');
  return dispatch(method, new NextRequest(`http://localhost/api/${p}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } }), { params: Promise.resolve({ path: p.split('/') }) });
}

async function person(isAdmin = false) {
  const { inviteUser } = await import('@/server/auth/people');
  const { createApiToken } = await import('@/server/auth/tokens');
  const user = await inviteUser({ email: `${uniq('p')}@example.com`, name: 'Person', isAdmin });
  const { token } = await createApiToken(user.id, { name: 't' });
  return { user, token };
}

async function sessionFor(userId: string | null, endedAt: Date, events = 3) {
  const { prisma } = await import('@/server/db');
  const s = await prisma().session.create({ data: { agent: 'claude-code', externalId: uniq('x'), sourcePath: '/x', sourceKey: uniq('k'), userId, endedAt } });
  await prisma().event.createMany({ data: Array.from({ length: events }, (_, i) => ({ sessionId: s.id, seq: i, kind: 'user_message', text: `message ${i}` })) });
  return s;
}

describe('retention', () => {
  it('accepts days or null and refuses anything else', async () => {
    const { setRetention, getRetention } = await import('@/server/retention');
    for (const bad of [0, 1.5, 4000, 'x', -1]) await expect(setRetention({ eventsDays: bad })).rejects.toThrow(/whole number/);
    await expect(setRetention(null)).rejects.toThrow();
    expect(await setRetention({ eventsDays: 30, runsDays: null })).toMatchObject({ eventsDays: 30, runsDays: null, auditDays: null });
    expect((await getRetention()).eventsDays).toBe(30);
  });

  it('removes only data older than the period, in bounded passes, and keeps deletion records', async () => {
    const { prisma } = await import('@/server/db');
    const { applyRetention, setRetention } = await import('@/server/retention');
    const db = prisma();
    await setRetention({ eventsDays: 30, runsDays: 30, auditDays: 30, notificationsDays: 30 });
    const old1 = await sessionFor(null, daysAgo(90));
    const old2 = await sessionFor(null, daysAgo(60));
    const fresh = await sessionFor(null, daysAgo(1));
    const oldRun = await db.run.create({ data: { purpose: 'work', executor: 'api', status: 'done', startedAt: daysAgo(90) } });
    const liveRun = await db.run.create({ data: { purpose: 'work', executor: 'api', status: 'running', startedAt: daysAgo(90) } });
    const oldAudit = await db.auditEvent.create({ data: { actor: 'x', action: 'api.post', at: daysAgo(90) } });
    const kept = await db.auditEvent.create({ data: { actor: 'x', action: 'people.data_deleted', at: daysAgo(90) } });
    await db.notification.create({ data: { title: 'old', at: daysAgo(90) } });

    const first = await applyRetention({ maxSessions: 1 });
    expect(first).toMatchObject({ sessions: 1, events: 3, more: true, runs: 1, audit: 1 });
    const second = await applyRetention({ maxSessions: 1 });
    expect(second).toMatchObject({ sessions: 1, more: false });
    expect(await db.session.count({ where: { id: { in: [old1.id, old2.id] } } })).toBe(0);
    expect(await db.event.count({ where: { sessionId: { in: [old1.id, old2.id] } } })).toBe(0);
    expect(await db.event.count({ where: { sessionId: fresh.id } })).toBe(3);
    expect(await db.run.findUnique({ where: { id: oldRun.id } })).toBeNull();
    expect(await db.run.findUnique({ where: { id: liveRun.id } })).not.toBeNull();
    expect(await db.auditEvent.findUnique({ where: { id: oldAudit.id } })).toBeNull();
    expect(await db.auditEvent.findUnique({ where: { id: kept.id } })).not.toBeNull();
    expect(await db.notification.count({ where: { title: 'old' } })).toBe(0);
    await setRetention({ eventsDays: null, runsDays: null, auditDays: null, notificationsDays: null });
  });
});

describe('per-person export and delete', () => {
  it('exports a ZIP with their sessions and events, admins only', async () => {
    const admin = await person(true);
    const member = await person();
    const s = await sessionFor(member.user.id, daysAgo(1));
    expect((await call('GET', `people/users/${member.user.id}/export`, member.token)).status).toBe(403);
    const res = await call('GET', `people/users/${member.user.id}/export`, admin.token);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.subarray(0, 2).toString()).toBe('PK');
    expect(buf.includes(Buffer.from(`events/${s.id}.jsonl`))).toBe(true);
    expect(buf.includes(Buffer.from('tokenHash'))).toBe(false);
    expect((await call('GET', 'people/users/nobody/export', admin.token)).status).toBe(404);
  });

  it('deletes the person and their data, keeps shared work and a deletion record', async () => {
    const { prisma } = await import('@/server/db');
    const db = prisma();
    const admin = await person(true);
    const member = await person();
    const s = await sessionFor(member.user.id, daysAgo(1));
    const dept = await db.department.create({ data: { key: uniq('d'), name: 'D', nameAr: 'د' } });
    const seat = await db.role.create({ data: { key: uniq('seat'), departmentId: dept.id, title: 'Seat', titleAr: 'مقعد', level: 'member', instructions: '-', kind: 'human', userId: member.user.id } });
    const thread = await db.chatThread.create({ data: { title: 'mine', userId: member.user.id } });

    expect((await call('DELETE', `people/users/${admin.user.id}`, admin.token)).status).toBe(400);
    const res = await call('DELETE', `people/users/${member.user.id}`, admin.token);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ deleted: true, sessions: 1, events: 3, askThreads: 1, seats: 1 });
    expect(await db.user.findUnique({ where: { id: member.user.id } })).toBeNull();
    expect(await db.session.findUnique({ where: { id: s.id } })).toBeNull();
    expect(await db.chatThread.findUnique({ where: { id: thread.id } })).toBeNull();
    expect((await db.role.findUnique({ where: { id: seat.id } }))?.userId).toBeNull();
    expect(await db.apiToken.count({ where: { userId: member.user.id } })).toBe(0);
    const rec = await db.auditEvent.findFirst({ where: { action: 'people.data_deleted', target: member.user.id } });
    expect(rec?.detail).not.toContain('@example.com');
    expect((await call('GET', 'sessions', member.token)).status).toBe(401);
  });
});

describe('rate limits', () => {
  it('limits failed authentication per IP with Retry-After', async () => {
    const { API_LIMITS, enforceApiLimit } = await import('@/server/auth/rate-limit');
    const ip = `203.0.113.${n++ % 200}`;
    for (let i = 0; i < API_LIMITS.authFailure; i++) expect(await enforceApiLimit('authFailure', ip)).toBeNull();
    const res = await enforceApiLimit('authFailure', ip);
    expect(res?.status).toBe(429);
    expect(Number(res?.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('answers 429 through the API once a token is over its limit', async () => {
    const { checkRateLimit } = await import('@/server/auth/rate-limit');
    const { prisma } = await import('@/server/db');
    const { token, user } = await person(true);
    const tok = await prisma().apiToken.findFirstOrThrow({ where: { userId: user.id } });
    for (let i = 0; i < 600; i++) await checkRateLimit(`api:api:token:${tok.id}`, 600, 60_000);
    expect((await call('GET', 'sessions', token)).status).toBe(429);
  }, 60_000);

  it('classes routes', async () => {
    const { apiLimitClass } = await import('@/server/auth/rate-limit');
    expect(apiLimitClass('ingest', false)).toBe('ingest');
    expect(apiLimitClass('mcp', false)).toBe('mcp');
    expect(apiLimitClass('read', true)).toBe('public');
    expect(apiLimitClass('read', false)).toBe('api');
  });
});

describe('structured logs and metrics', () => {
  it('writes one JSON line per request with the route pattern, ids and CloudWatch metrics, never the token', async () => {
    const { token, user } = await person(true);
    const lines: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    });
    let res: Response;
    try {
      res = await call('GET', `people/users/${user.id}/export`, token, { 'x-request-id': 'req-123' });
    } finally {
      spy.mockRestore();
    }
    expect(res.headers.get('x-request-id')).toBe('req-123');
    const line = lines.map((l) => l.trim()).filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)).find((l) => l.msg === 'request');
    expect(line).toMatchObject({ requestId: 'req-123', method: 'GET', route: 'people/users/:id/export', status: 200, userId: user.id, Requests: 1, Errors: 0 });
    expect(line._aws.CloudWatchMetrics[0].Namespace).toBe('DevContinuity');
    expect(JSON.stringify(lines)).not.toContain(token);
  });

  it('replaces an unsafe request id', async () => {
    const { requestIdFrom } = await import('@/server/observability');
    expect(requestIdFrom('ok-1')).toBe('ok-1');
    expect(requestIdFrom('bad\nid')).not.toContain('\n');
    expect(requestIdFrom(null)).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('department budgets', () => {
  it('shows budget use and alerts once per threshold and month', async () => {
    const { prisma } = await import('@/server/db');
    const { budgetLevel, checkDepartmentBudgets, costOverview } = await import('@/server/costs');
    const db = prisma();
    const dept = await db.department.create({ data: { key: uniq('b'), name: 'Budgeted', nameAr: 'بميزانية', budgetUsd: 10 } });
    await db.usageRecord.create({ data: { providerKind: 'anthropic', model: 'm', job: 'j', departmentId: dept.id, costUsd: 8.5 } });
    expect(await checkDepartmentBudgets()).toBe(1);
    expect(await checkDepartmentBudgets()).toBe(0);
    await db.usageRecord.create({ data: { providerKind: 'anthropic', model: 'm', job: 'j', departmentId: dept.id, costUsd: 2 } });
    expect(await checkDepartmentBudgets()).toBe(1);
    expect(await db.notification.count({ where: { dedupeKey: { startsWith: `budget:${dept.id}:` } } })).toBe(2);
    vi.stubEnv('DEVCONTINUITY_MODE', 'personal'); // costOverview's per-day query is dialect-specific; this file runs on SQLite
    const row = await costOverview()
      .then((c) => c.byDepartment.find((d) => d.id === dept.id))
      .finally(() => vi.stubEnv('DEVCONTINUITY_MODE', 'server'));
    expect(row).toMatchObject({ budgetUsd: 10, level: 'over', departmentAr: 'بميزانية' });
    expect([budgetLevel(null), budgetLevel(79), budgetLevel(80), budgetLevel(100)]).toEqual(['ok', 'ok', 'warning', 'over']);
  });

  it('does not queue a repeated notification again', async () => {
    const { notify } = await import('@/server/audit');
    const { prisma } = await import('@/server/db');
    const key = uniq('dedupe');
    await notify('info', 'once', undefined, undefined, key);
    await notify('info', 'once', undefined, undefined, key);
    expect(await prisma().notification.count({ where: { dedupeKey: key } })).toBe(1);
  });
});

describe('vault key rotation', () => {
  it('re-encrypts every secret, or nothing when the old key is wrong', async () => {
    const { getSecret, rekeyVault, setSecret } = await import('@/server/security/vault');
    const { prisma } = await import('@/server/db');
    await setSecret('rekey.test', 'hunter2');
    const before = (await prisma().secret.findUniqueOrThrow({ where: { name: 'rekey.test' } })).cipher;
    const next = Buffer.alloc(32, 8);
    await expect(rekeyVault(Buffer.alloc(32, 1), next)).rejects.toThrow();
    expect((await prisma().secret.findUniqueOrThrow({ where: { name: 'rekey.test' } })).cipher).toBe(before);
    await expect(rekeyVault(Buffer.from(KEY, 'base64'), Buffer.from(KEY, 'base64'))).rejects.toThrow(/same/);
    expect(await rekeyVault(Buffer.from(KEY, 'base64'), next)).toBeGreaterThanOrEqual(1);
    vi.stubEnv('DEVCONTINUITY_VAULT_KEY', next.toString('base64'));
    expect(await getSecret('rekey.test')).toBe('hunter2');
  });
});
