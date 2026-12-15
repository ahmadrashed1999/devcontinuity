import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * Phase 3: people, sessions, personal API tokens, magic links, permissions, approver routing and
 * audit actors. Runs on the SQLite test database, switching only the request guards to server mode
 * where needed after the shared Prisma client has been created.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-auth-'));
process.env.DEVCONTINUITY_DATA_DIR = path.join(tmp, 'data');
fs.mkdirSync(process.env.DEVCONTINUITY_DATA_DIR, { recursive: true });
const dbFile = path.join(process.env.DEVCONTINUITY_DATA_DIR, 'devcontinuity.db');

beforeAll(async () => {
  vi.stubEnv('DEVCONTINUITY_DATA_DIR', path.join(tmp, 'data'));
  execSync('npx prisma migrate deploy', { env: { ...process.env, DATABASE_URL: `file:${dbFile.replace(/\\/g, '/')}` }, stdio: 'ignore' });
  const { ensureDb } = await import('@/server/db');
  await ensureDb();
}, 180_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  const { disconnectDb } = await import('@/server/db');
  await disconnectDb();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

let n = 0;
const uniq = (p: string) => `${p}-${++n}-${Date.now().toString(36)}`;
const email = (p = 'user') => `${uniq(p)}@example.com`;

describe('permission matrix', () => {
  it('applies levels per department and company-wide', async () => {
    const { can, capabilities } = await import('@/server/auth/permissions');
    const u = (level: string, departmentId: string | null = 'dept-a') => ({ kind: 'user' as const, isAdmin: false, memberships: [{ departmentId, level }] });

    expect(can(u('viewer'), 'read')).toBe(true);
    expect(can(u('viewer'), 'write')).toBe(false);
    expect(can(u('member'), 'write')).toBe(true);
    expect(can(u('member'), 'analyze')).toBe(true);
    expect(can(u('member'), 'costs')).toBe(false);
    expect(can(u('manager'), 'costs')).toBe(true);
    expect(can(u('manager'), 'audit')).toBe(true);
    expect(can(u('manager'), 'config')).toBe(false);
    expect(can(u('admin'), 'config')).toBe(false); // a department admin is not a company admin
    expect(can(u('admin', null), 'config')).toBe(true);
    expect(can(u('admin', null), 'people')).toBe(true);
    expect(can({ kind: 'user', isAdmin: true, memberships: [] }, 'config')).toBe(true);
    expect(can({ kind: 'user', isAdmin: false, memberships: [] }, 'write')).toBe(false);
    expect(can({ kind: 'user', isAdmin: false, memberships: [] }, 'read')).toBe(true);

    // Personal owner and break-glass token are admins of everything.
    expect(can({ kind: 'personal', isAdmin: true }, 'people')).toBe(true);
    expect(can({ kind: 'breakglass', isAdmin: true }, 'config')).toBe(true);
    expect(can(null, 'read')).toBe(false);

    // Department-scoped actions resolve the level in that department.
    expect(can(u('viewer', 'dept-a'), 'office.read', 'dept-a')).toBe(true);
    expect(can(u('viewer', 'dept-a'), 'office.read', 'dept-b')).toBe(false);
    expect(can(u('viewer', null), 'office.read', 'dept-b')).toBe(true); // company-wide
    expect(can(u('member', 'dept-a'), 'office.use', 'dept-a')).toBe(true);
    expect(can(u('viewer', 'dept-a'), 'office.use', 'dept-a')).toBe(false);
    expect(can(u('manager', 'dept-a'), 'org.department', 'dept-a')).toBe(true);
    expect(can(u('member', 'dept-a'), 'org.department', 'dept-a')).toBe(false);
    expect(can(u('manager', 'dept-a'), 'org.department')).toBe(false); // department required
    expect(can(u('manager', 'dept-a'), 'org.role', 'dept-a')).toBe(true);
    expect(can(u('admin', 'dept-a'), 'workitem', 'dept-a')).toBe(true);
    expect(can(u('manager', 'dept-a'), 'workitem', 'dept-b')).toBe(false);

    expect(capabilities({ kind: 'user', isAdmin: false, memberships: [{ departmentId: null, level: 'viewer' }] })).toMatchObject({ admin: false, people: false, write: false, costs: false });
    expect(capabilities({ kind: 'personal', isAdmin: true })).toMatchObject({ admin: true, people: true, org: true, costs: true, audit: true, tokens: true, write: true });
  });
});

describe('route permission coverage', () => {
  it('declares a known permission on every route; department-scoped routes have a resolver', async () => {
    const { allRoutes } = await import('@/app/api/[...path]/route');
    const { PERMISSIONS } = await import('@/server/auth/permissions');
    expect(allRoutes.length).toBeGreaterThan(150);
    const used = new Set<string>();
    for (const route of allRoutes) {
      const [method, pattern, handler, access] = route;
      expect(typeof method, `${method} ${pattern}`).toBe('string');
      expect(typeof pattern, `${method} ${pattern}`).toBe('string');
      expect(typeof handler, `${method} ${pattern}`).toBe('function');
      expect(access, `${method} ${pattern} has no permission`).toBeTruthy();
      expect(access.action in PERMISSIONS, `${method} ${pattern} unknown action ${access?.action}`).toBe(true);
      if (PERMISSIONS[access.action].departmentScoped) expect(typeof access.department, `${method} ${pattern} needs a department resolver`).toBe('function');
      used.add(access.action);
    }
    // Every route action in the table is actually used (internal MCP/work-item checks have no route of their own).
    const routeActions = Object.entries(PERMISSIONS as Record<string, { internal?: boolean }>).filter(([, r]) => !r.internal).map(([k]) => k).sort();
    expect([...used].sort()).toEqual(routeActions);
  });
});

describe('people admin', () => {
  it('invites a person with lower-case email and memberships, changes levels and refuses duplicates', async () => {
    const { inviteUser, addMembership, listPeople, removeMembership, updateMembership, updatePerson } = await import('@/server/auth/people');
    const { prisma } = await import('@/server/db');
    const dept = await prisma().department.create({ data: { key: uniq('dept'), name: 'Dept', nameAr: 'قسم' } });
    const mail = `Mixed-${uniq('Case')}@Example.COM`;
    const user = await inviteUser({ email: mail, name: 'Dana', memberships: [{ departmentId: dept.id, level: 'member' }, { departmentId: null, level: 'viewer' }] });
    expect(user.email).toBe(mail.toLowerCase());
    expect(user.memberships).toHaveLength(2);
    await expect(inviteUser({ email: mail })).rejects.toMatchObject({ status: 409 });
    await expect(inviteUser({ email: 'not-an-email' })).rejects.toMatchObject({ status: 400 });
    await expect(inviteUser({ email: email(), memberships: [{ departmentId: dept.id, level: 'superadmin' }] })).rejects.toMatchObject({ status: 400 });

    const m = await addMembership(user.id, { departmentId: dept.id, level: 'manager' }).catch((e) => e);
    // The department membership already exists.
    expect(m).toMatchObject({ status: 409 });
    const extraDept = await prisma().department.create({ data: { key: uniq('dept'), name: 'Dept 2', nameAr: 'قسم 2' } });
    const added = await addMembership(user.id, { departmentId: extraDept.id, level: 'manager' });
    expect(added.level).toBe('manager');
    const changed = await updateMembership(added.id, { level: 'admin' });
    expect(changed.level).toBe('admin');
    await removeMembership(added.id);
    const data = await listPeople();
    expect(data.users.find((u) => u.id === user.id)?.memberships.some((x) => x.id === added.id)).toBe(false);

    const disabled = await updatePerson(user.id, { status: 'disabled' });
    expect(disabled.status).toBe('disabled');
    await expect(updatePerson(user.id, { status: 'gone' })).rejects.toMatchObject({ status: 400 });
  });

  it('keeps at least one active admin and deletes sessions when disabling', async () => {
    const { inviteUser, updatePerson } = await import('@/server/auth/people');
    const { createUserSession, resolveSession } = await import('@/server/auth/sessions');
    const { prisma } = await import('@/server/db');
    await prisma().user.updateMany({ where: { isAdmin: true }, data: { isAdmin: false } });
    const admin = await inviteUser({ email: email('admin'), isAdmin: true });
    expect(admin.isAdmin).toBe(true);
    await expect(updatePerson(admin.id, { status: 'disabled' })).rejects.toMatchObject({ status: 400 });
    await expect(updatePerson(admin.id, { isAdmin: false })).rejects.toMatchObject({ status: 400 });
    const second = await inviteUser({ email: email('second'), memberships: [{ departmentId: null, level: 'member' }] });
    const s = await createUserSession(second.id, 'vitest');
    expect(await resolveSession(s.token)).not.toBeNull();
    await updatePerson(second.id, { status: 'disabled' });
    expect(await resolveSession(s.token)).toBeNull();
    await expect(updatePerson('missing-id', { name: 'x' })).rejects.toMatchObject({ status: 404 });
  });
});

describe('sessions', () => {
  it('stores only a hash, expires, signs out and refuses disabled users', async () => {
    const { createUserSession, resolveSession, deleteUserSession, sessionCookie } = await import('@/server/auth/sessions');
    const { hashToken } = await import('@/server/auth/crypto');
    const { inviteUser } = await import('@/server/auth/people');
    const { prisma } = await import('@/server/db');
    const user = await inviteUser({ email: email('session') });
    const s = await createUserSession(user.id, 'vitest-agent');
    const row = await prisma().userSession.findUniqueOrThrow({ where: { id: hashToken(s.token) } });
    expect(row.userId).toBe(user.id);
    expect(row.id).not.toBe(s.token);
    expect(sessionCookie(s.token, s.expiresAt)).toContain('HttpOnly; Secure; SameSite=Lax');
    expect((await resolveSession(s.token))?.userId).toBe(user.id);
    expect((await prisma().userSession.findUniqueOrThrow({ where: { id: row.id } })).lastUsedAt.getTime()).toBeGreaterThanOrEqual(row.lastUsedAt.getTime());
    await prisma().userSession.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await resolveSession(s.token)).toBeNull();
    const s2 = await createUserSession(user.id);
    expect(await deleteUserSession(s2.token)).toBe(1);
    expect(await resolveSession(s2.token)).toBeNull();
    const s3 = await createUserSession(user.id);
    await prisma().user.update({ where: { id: user.id }, data: { status: 'disabled' } });
    expect(await resolveSession(s3.token)).toBeNull();
    expect(await deleteUserSession('not a well formed token')).toBe(0);
  });
});

describe('personal API tokens', () => {
  it('shows the token once, stores its SHA-256 and last 4, and enforces revoke/expiry/user status', async () => {
    const { createApiToken, resolveApiToken, revokeApiToken } = await import('@/server/auth/tokens');
    const { hashToken } = await import('@/server/auth/crypto');
    const { inviteUser } = await import('@/server/auth/people');
    const { prisma } = await import('@/server/db');
    const user = await inviteUser({ email: email('token') });
    const { token, record } = await createApiToken(user.id, { name: 'CLI', kind: 'connector' });
    expect(token.startsWith('dcpat_')).toBe(true);
    expect(record.last4).toBe(token.slice(-4));
    expect(record.kind).toBe('connector');
    expect(JSON.stringify(record)).not.toContain(token);
    const row = await prisma().apiToken.findUniqueOrThrow({ where: { id: record.id } });
    expect(row.tokenHash).toBe(hashToken(token));
    expect(row.tokenHash).not.toBe(token);
    expect((await resolveApiToken(token))?.user.id).toBe(user.id);
    expect((await prisma().apiToken.findUniqueOrThrow({ where: { id: record.id } })).lastUsedAt).not.toBeNull();

    await expect(createApiToken(user.id, { name: 'bad', kind: 'root' })).rejects.toMatchObject({ status: 400 });
    await expect(createApiToken(user.id, { name: '', kind: 'user' })).rejects.toMatchObject({ status: 400 });
    await expect(createApiToken(user.id, { name: 'past', kind: 'user', expiresAt: new Date(Date.now() - 1000).toISOString() })).rejects.toMatchObject({ status: 400 });

    // Revoked tokens stop working immediately.
    expect(await revokeApiToken(record.id)).toBe(true);
    expect(await resolveApiToken(token)).toBeNull();
    expect(await revokeApiToken(record.id)).toBe(false);

    // Expired tokens stop working.
    const second = await createApiToken(user.id, { name: 'Expiring', kind: 'agent', expiresAt: new Date(Date.now() + 60_000).toISOString() });
    await prisma().apiToken.update({ where: { id: second.record.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await resolveApiToken(second.token)).toBeNull();

    // Disabled users' tokens stop working.
    const third = await createApiToken(user.id, { name: 'Live', kind: 'user' });
    await prisma().user.update({ where: { id: user.id }, data: { status: 'disabled' } });
    expect(await resolveApiToken(third.token)).toBeNull();
  });
});

describe('email magic links', () => {
  it('is single use and expires after 15 minutes', async () => {
    const { issueMagicLink, consumeMagicLink } = await import('@/server/auth/magic');
    const { inviteUser } = await import('@/server/auth/people');
    const { prisma } = await import('@/server/db');
    const mail = email('magic');
    await inviteUser({ email: mail });
    const { token, expiresAt } = await issueMagicLink(mail);
    expect(expiresAt.getTime() - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(15 * 60_000 + 1000);
    const row = await prisma().magicLinkToken.findFirstOrThrow({ where: { email: mail.toLowerCase() } });
    expect(row.tokenHash).not.toBe(token);
    expect((await consumeMagicLink(token))).toEqual({ ok: true, email: mail.toLowerCase() });
    expect((await consumeMagicLink(token)).ok).toBe(false);

    const expired = await issueMagicLink(mail, new Date(Date.now() - 20 * 60_000));
    expect((await consumeMagicLink(expired.token)).ok).toBe(false);
    const unknown = await issueMagicLink(email('unknown'));
    expect(await consumeMagicLink(unknown.token)).toEqual({ ok: false, reason: 'not_invited' });
  });

  it('rate limits per email and per IP and gives the same response for unknown emails', async () => {
    const { requestMagicLink, MAGIC_LIMIT_PER_EMAIL } = await import('@/server/auth/magic');
    const { checkRateLimit, clearRateLimits } = await import('@/server/auth/rate-limit');
    const { inviteUser } = await import('@/server/auth/people');
    vi.stubEnv('DEVCONTINUITY_SMTP_HOST', 'smtp.test');
    vi.stubEnv('DEVCONTINUITY_SMTP_FROM', 'dc@test');
    const mail = email('ratelimit');
    await inviteUser({ email: mail });
    const sent: string[] = [];
    const send = async (m: { to: string; url: string }) => {
      sent.push(m.url);
    };
    for (let i = 0; i < MAGIC_LIMIT_PER_EMAIL; i++) {
      const r = await requestMagicLink({ email: mail, ip: `10.0.0.${i + 1}`, baseUrl: 'https://ai.test', send });
      expect(r.status).toBe(200);
      expect(r.sent).toBe(true);
      expect(r.body).toEqual({ ok: true });
    }
    expect(sent.every((u) => u.startsWith('https://ai.test/api/auth/magic/verify?token='))).toBe(true);
    const limited = await requestMagicLink({ email: mail, ip: '10.0.0.99', baseUrl: 'https://ai.test', send });
    expect(limited.status).toBe(429);

    const unknown = await requestMagicLink({ email: email('doesnotexist'), ip: '10.0.0.50', baseUrl: 'https://ai.test', send });
    expect(unknown.status).toBe(200);
    expect(unknown.sent).toBe(false);
    expect(unknown.body).toEqual({ ok: true });

    // IP limit: fill the bucket for an IP, then a fresh email from it is refused.
    for (let i = 0; i < 20; i++) await checkRateLimit('magic:ip:10.9.9.9', 20, 15 * 60_000);
    const byIp = await requestMagicLink({ email: email('fresh'), ip: '10.9.9.9', baseUrl: 'https://ai.test', send });
    expect(byIp.status).toBe(429);
    await clearRateLimits('magic:ip:10.9.9.9');
  });
});

describe('app-level OIDC state', () => {
  it('seals state with PKCE verifier/nonce, rejects tampering and expiry, and keeps next internal', async () => {
    const { sealOidcState, openOidcState, oidcRedirectUri, OIDC_CALLBACK_PATH } = await import('@/server/auth/oidc');
    const key = crypto.randomBytes(32);
    const sealed = sealOidcState({ state: 'st', nonce: 'no', verifier: 'ver', next: '/settings?tab=people' }, key);
    expect(openOidcState(sealed, key)).toMatchObject({ state: 'st', nonce: 'no', verifier: 'ver', next: '/settings?tab=people' });
    expect(openOidcState(`${sealed}x`, key)).toBeNull();
    expect(openOidcState(sealed, crypto.randomBytes(32))).toBeNull();
    expect(openOidcState(sealed, key, Date.now() + 11 * 60_000)).toBeNull();
    expect(openOidcState(sealOidcState({ state: 'a', nonce: 'b', verifier: 'c', next: 'https://evil.example' }, key), key)?.next).toBe('/');
    expect(openOidcState(undefined, key)).toBeNull();
    expect(oidcRedirectUri('https://ai.example.com')).toBe(`https://ai.example.com${OIDC_CALLBACK_PATH}`);
  });
});

describe('approver routing', () => {
  it('routes to named approver, then department manager (preferring the department), then admins', async () => {
    const { resolveApprover } = await import('@/server/auth/approvers');
    const { inviteUser } = await import('@/server/auth/people');
    const { prisma } = await import('@/server/db');
    const dept = await prisma().department.create({ data: { key: uniq('approve'), name: 'Ops', nameAr: 'عمليات' } });
    const other = await prisma().department.create({ data: { key: uniq('approve'), name: 'Other', nameAr: 'أخرى' } });
    const named = await inviteUser({ email: email('named') });
    const deptManager = await inviteUser({ email: email('mgr'), memberships: [{ departmentId: dept.id, level: 'manager' }] });
    const otherManager = await inviteUser({ email: email('other'), memberships: [{ departmentId: other.id, level: 'manager' }] });
    const companyManager = await inviteUser({ email: email('cmgr'), memberships: [{ departmentId: null, level: 'manager' }] });
    const inactive = await inviteUser({ email: email('inactive'), memberships: [{ departmentId: dept.id, level: 'manager' }] });
    await prisma().user.update({ where: { id: inactive.id }, data: { status: 'disabled' } });

    expect(await resolveApprover({ namedUserId: named.id, departmentId: dept.id })).toBe(named.id);
    expect(await resolveApprover({ namedUserId: inactive.id, departmentId: dept.id })).toBe(deptManager.id);
    expect(await resolveApprover({ departmentId: dept.id })).toBe(deptManager.id);
    expect(await resolveApprover({ departmentId: other.id })).toBe(otherManager.id);

    // A department with only a company-wide manager gets that manager.
    const dept2 = await prisma().department.create({ data: { key: uniq('approve'), name: 'No head', nameAr: 'بلا رئيس' } });
    expect(await resolveApprover({ departmentId: dept2.id })).toBe(companyManager.id);

    // No manager at all -> null (admins answer).
    const dept3 = await prisma().department.create({ data: { key: uniq('approve'), name: 'Flat', nameAr: 'مسطح' } });
    await prisma().membership.updateMany({ where: { userId: companyManager.id }, data: { level: 'member' } });
    expect(await resolveApprover({ departmentId: dept3.id })).toBeNull();
    expect(await resolveApprover({})).toBeNull();

    // The role's department is used when no department is passed.
    const role = await prisma().role.create({ data: { key: uniq('role'), departmentId: dept.id, title: 'Head', titleAr: 'رئيس', level: 'head', instructions: 'x' } });
    expect(await resolveApprover({ fromRoleKey: role.key })).toBe(deptManager.id);
  });
});

describe('audit actor', () => {
  it('records the acting user and token ids from the request context, and keeps personal/background actor text', async () => {
    const { audit } = await import('@/server/audit');
    const { runWithActor } = await import('@/server/auth/context');
    const { prisma } = await import('@/server/db');
    const userActor = { kind: 'user' as const, isAdmin: false, label: 'dana@example.com', userId: 'u-1', email: 'dana@example.com', tokenId: 'tok-9' };
    await runWithActor(userActor, async () => {
      await audit('owner', 'test.user', 'target-1', { a: 1 });
    });
    const a = await prisma().auditEvent.findFirstOrThrow({ where: { action: 'test.user' } });
    expect(a.actor).toBe('dana@example.com');
    expect(a.actorUserId).toBe('u-1');
    expect(a.actorTokenId).toBe('tok-9');

    await runWithActor({ kind: 'breakglass', isAdmin: true, label: 'break-glass' }, async () => {
      await audit('owner', 'test.breakglass');
    });
    const b = await prisma().auditEvent.findFirstOrThrow({ where: { action: 'test.breakglass' } });
    expect(b.actor).toBe('break-glass');
    expect(b.actorUserId).toBeNull();
    expect(b.actorTokenId).toBeNull();

    await audit('owner', 'test.personal');
    const c = await prisma().auditEvent.findFirstOrThrow({ where: { action: 'test.personal' } });
    expect(c.actor).toBe('owner');
    expect(c.actorUserId).toBeNull();
  });
});

describe('central API enforcement (server mode guards on the SQLite test database)', () => {
  it('checks permissions centrally, resolves department-scoped routes, audits mutations and answers decisions', async () => {
    // The shared client is already created against SQLite; ensureDb is cached before switching the guards.
    const { ensureDb, prisma, setSetting } = await import('@/server/db');
    await ensureDb();
    const { NextRequest } = await import('next/server');
    const { dispatch } = await import('@/app/api/[...path]/route');
    const { inviteUser } = await import('@/server/auth/people');
    const { createUserSession } = await import('@/server/auth/sessions');
    const { runWithActor } = await import('@/server/auth/context');
    const { answerDecision } = await import('@/modules/org/server/engine');
    vi.stubEnv('DEVCONTINUITY_MODE', 'server');
    vi.stubEnv('DEVCONTINUITY_API_TOKEN', 'a'.repeat(64));
    try {
      const admin = await inviteUser({ email: email('admin'), isAdmin: true });
      const viewer = await inviteUser({ email: email('viewer'), memberships: [{ departmentId: null, level: 'viewer' }] });
      const member = await inviteUser({ email: email('member'), memberships: [{ departmentId: null, level: 'member' }] });
      const adminSession = await createUserSession(admin.id);
      const viewerSession = await createUserSession(viewer.id);
      const memberSession = await createUserSession(member.id);
      const call = (method: string, p: string, actorSession?: string, body?: unknown) =>
        dispatch(method, new NextRequest(`http://localhost/api/${p}`, {
          method,
          headers: { ...(actorSession ? { cookie: `dc_session=${actorSession}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }), { params: Promise.resolve({ path: p.split('/') }) });

      expect((await call('GET', 'people')).status).toBe(401);
      expect((await call('GET', 'people', viewerSession.token)).status).toBe(403);
      expect((await call('GET', 'people', adminSession.token)).status).toBe(200);
      const breakglass = await dispatch('GET', new NextRequest('http://localhost/api/people', { headers: { authorization: `Bearer ${'a'.repeat(64)}` } }), { params: Promise.resolve({ path: ['people'] }) });
      expect(breakglass.status).toBe(200);

      // Central audit fallback for a mutation whose handler has no explicit audit.
      const task = await prisma().task.create({ data: { title: 'Before' } });
      const patched = await call('PATCH', `tasks/${task.id}`, memberSession.token, { title: 'After' });
      expect(patched.status).toBe(200);
      const audited = await prisma().auditEvent.findFirstOrThrow({ where: { action: 'api.patch', target: `/tasks/${task.id}` } });
      expect(audited.actorUserId).toBe(member.id);
      expect(audited.actor).toBe(member.email);

      // Department-scoped route: a manager of another department is refused; the right manager gets through.
      await setSetting('features', { aiOrg: true });
      const d1 = await prisma().department.create({ data: { key: uniq('scoped'), name: 'Alpha', nameAr: 'ألفا' } });
      const d2 = await prisma().department.create({ data: { key: uniq('scoped'), name: 'Beta', nameAr: 'بيتا' } });
      const mgr1 = await inviteUser({ email: email('mgr1'), memberships: [{ departmentId: d1.id, level: 'manager' }] });
      const mgr2 = await inviteUser({ email: email('mgr2'), memberships: [{ departmentId: d2.id, level: 'manager' }] });
      const s1 = await createUserSession(mgr1.id);
      const s2 = await createUserSession(mgr2.id);
      expect((await call('PATCH', `departments/${d1.id}`, s2.token, { name: 'Hacked' })).status).toBe(403);
      expect((await call('PATCH', `departments/${d1.id}`, s1.token, { name: 'Renamed' })).status).toBe(200);
      expect((await prisma().department.findUniqueOrThrow({ where: { id: d1.id } })).name).toBe('Renamed');

      // Only the assigned approver or a company admin may answer a decision.
      const assignee = await inviteUser({ email: email('assignee'), memberships: [{ departmentId: null, level: 'member' }] });
      const d = await prisma().decisionRequest.create({ data: { kind: 'generic', title: 'Pick', question: 'Pick one', options: JSON.stringify([{ id: 'yes', label: 'Yes' }]), assigneeUserId: assignee.id } });
      const assigneeActor = { kind: 'user' as const, isAdmin: false, label: assignee.email, userId: assignee.id, email: assignee.email, memberships: [{ departmentId: null, level: 'member' }] };
      const memberActor = { kind: 'user' as const, isAdmin: false, label: member.email, userId: member.id, email: member.email, memberships: [{ departmentId: null, level: 'member' }] };
      await expect(runWithActor(memberActor, () => answerDecision(d.id, 'yes'))).rejects.toMatchObject({ status: 403 });
      const answered = await runWithActor(assigneeActor, () => answerDecision(d.id, 'yes'));
      expect(answered.message).toBeTruthy();
      const adminActor = { kind: 'user' as const, isAdmin: true, label: admin.email, userId: admin.id, email: admin.email, memberships: [{ departmentId: null, level: 'admin' }] };
      const d2row = await prisma().decisionRequest.create({ data: { kind: 'generic', title: 'Pick 2', question: 'Pick one', options: JSON.stringify([{ id: 'yes', label: 'Yes' }]), assigneeUserId: null } });
      await expect(runWithActor(assigneeActor, () => answerDecision(d2row.id, 'yes'))).rejects.toMatchObject({ status: 403 });
      await expect(runWithActor(adminActor, () => answerDecision(d2row.id, 'yes'))).resolves.toMatchObject({ message: expect.any(String) });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
