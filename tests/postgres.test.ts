import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Server mode against a real Postgres. Skipped unless DEVCONTINUITY_TEST_PG_URL points at a Postgres
 * server; the test creates its own uniquely named database there and drops it afterwards.
 * Run it with `npm run test:postgres`, which also switches the Prisma client.
 */
const adminUrl = process.env.DEVCONTINUITY_TEST_PG_URL;
const testDb = `dc_test_${process.pid}_${Date.now()}`;
const url = adminUrl ? Object.assign(new URL(adminUrl), { pathname: `/${testDb}` }).toString() : undefined;

async function admin(sql: string) {
  const { PrismaClient } = await import('@prisma/client');
  const c = new PrismaClient({ datasources: { db: { url: adminUrl } } });
  try {
    await c.$executeRawUnsafe(sql);
  } finally {
    await c.$disconnect();
  }
}

describe.skipIf(!adminUrl)('server mode on Postgres', () => {
  beforeAll(async () => {
    process.env.DEVCONTINUITY_MODE = 'server';
    process.env.DATABASE_URL = url;
    await admin(`CREATE DATABASE "${testDb}"`);
    const prismaCli = path.join('node_modules', 'prisma', 'build', 'index.js');
    execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy', '--schema', 'prisma/postgres/schema.prisma'], { env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' });
    const { ensureDb, prisma } = await import('@/server/db');
    await ensureDb();
    const db = prisma();
    const project = await db.project.create({ data: { name: 'Billing', slug: 'billing', rootPath: '/srv/billing', pathKey: '/srv/billing' } });
    const s = await db.session.create({ data: { agent: 'claude-code', externalId: 'ext-1', projectId: project.id, title: 'Fix the Invoice Totals', sourcePath: '/x', sourceKey: 'k1' } });
    await db.event.createMany({
      data: [
        { sessionId: s.id, seq: 1, kind: 'user_message', text: 'Please fix the rounding bug in invoice totals' },
        { sessionId: s.id, seq: 2, kind: 'assistant_message', text: 'Rounding now uses banker rounding for invoices.' },
        { sessionId: s.id, seq: 3, kind: 'user_message', text: 'أضف ملخص الفاتورة باللغة العربية' },
        { sessionId: s.id, seq: 4, kind: 'file_op', text: 'invoice rounding (not a searchable kind)' },
      ],
    });
    await db.usageRecord.create({ data: { providerKind: 'anthropic', model: 'm', job: 'plan', costUsd: 0.25 } });
  }, 180_000);

  afterAll(async () => {
    const { disconnectDb } = await import('@/server/db');
    await disconnectDb();
    await admin(`DROP DATABASE IF EXISTS "${testDb}"`);
  });

  it('finds events with Postgres full-text search, prefix matching and snippets', async () => {
    const { searchEvents } = await import('@/server/search');
    const r = await searchEvents('invoic round');
    expect(r.total).toBe(2);
    expect(r.hits.map((h) => h.seq).sort()).toEqual([1, 2]);
    expect(r.hits[0].snippet).toMatch(/\[\[\w+\]\]/);
    expect(r.hits[0].projectName).toBe('Billing');
    expect((await searchEvents('الفاتورة')).total).toBe(1);
    expect((await searchEvents('rounding', { agent: 'codex' })).total).toBe(0);
    expect((await searchEvents("x' ); drop table \"Event\"; --")).total).toBe(0);
  });

  it('uses the GIN index for the search condition', async () => {
    const { prisma } = await import('@/server/db');
    const { FTS_KINDS_SQL } = await import('@/server/db');
    // On a 4-row table the planner prefers any index; remove the competing one in this throwaway database.
    await prisma().$executeRawUnsafe('DROP INDEX "Event_sessionId_kind_idx"');
    await prisma().$executeRawUnsafe('SET enable_seqscan = off');
    const plan = await prisma().$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN SELECT 1 FROM "Event" e WHERE to_tsvector('simple', e."text") @@ to_tsquery('simple', 'invoice:*') AND e."text" IS NOT NULL AND e."kind" IN (${FTS_KINDS_SQL})`);
    expect(plan.map((p) => p['QUERY PLAN']).join('\n')).toContain('Event_fts_idx');
  });

  it('prunes the Event table in index-backed batches, applies retention and deletes a person on Postgres', async () => {
    const { prisma } = await import('@/server/db');
    const { applyRetention, deleteSessionFully, setRetention } = await import('@/server/retention');
    const db = prisma();
    const plan = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
      return tx.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN DELETE FROM "Event" WHERE "id" IN (SELECT "id" FROM "Event" WHERE "sessionId" = 'x' LIMIT 5000)`);
    });
    expect(plan.map((p) => p['QUERY PLAN']).join('\n')).toMatch(/Index.*Event_sessionId_seq_idx/);
    const sessionPlan = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
      return tx.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN SELECT "id" FROM "Session" WHERE "endedAt" < now() LIMIT 201`);
    });
    expect(sessionPlan.map((p) => p['QUERY PLAN']).join('\n')).toContain('Session_endedAt_idx');

    const mk = async (key: string, endedAt: Date) => {
      const s = await db.session.create({ data: { agent: 'claude-code', externalId: key, sourcePath: '/x', sourceKey: key, endedAt } });
      await db.event.createMany({ data: [1, 2, 3].map((seq) => ({ sessionId: s.id, seq, kind: 'user_message', text: `t${seq}` })) });
      return s;
    };
    const lone = await mk('p7-lone', new Date());
    expect(await deleteSessionFully(lone.id)).toBe(3);
    const old = await mk('p7-old', new Date(Date.now() - 400 * 86400_000));
    await setRetention({ eventsDays: 365 });
    expect(await applyRetention()).toMatchObject({ sessions: 1, events: 3 });
    expect(await db.session.findUnique({ where: { id: old.id } })).toBeNull();
    await setRetention({ eventsDays: null });

    const { inviteUser } = await import('@/server/auth/people');
    const { deleteUserData, exportUserData } = await import('@/server/user-data');
    const u = await inviteUser({ email: 'p7-erase@example.com' });
    await db.session.create({ data: { agent: 'claude-code', externalId: 'p7-u', sourcePath: '/x', sourceKey: 'p7-u', userId: u.id } });
    expect((await exportUserData(u.id)).bytes.subarray(0, 2).toString()).toBe('PK');
    expect(await deleteUserData(u.id)).toMatchObject({ sessions: 1 });
    expect(await db.user.findUnique({ where: { id: u.id } })).toBeNull();
  });

  it('matches names case-insensitively like SQLite did', async () => {
    const { globalSearch } = await import('@/server/search');
    const r = await globalSearch('invoice totals');
    expect(r.sessions.map((s) => s.title)).toEqual(['Fix the Invoice Totals']);
    expect((await globalSearch('BILLING')).projects).toHaveLength(1);
  });

  it('groups spending by day', async () => {
    const { costOverview } = await import('@/server/costs');
    const c = await costOverview();
    expect(c.byDay).toHaveLength(1);
    expect(c.byDay[0].costUsd).toBeCloseTo(0.25);
    expect(c.byDay[0].day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('lets only one process hold a lease lock', async () => {
    const { isLocked, withLock } = await import('@/server/lock');
    const slow = () => new Promise((r) => setTimeout(() => r('done'), 300));
    const results = await Promise.all([withLock('pg-test', 10_000, slow), withLock('pg-test', 10_000, slow)]);
    // Both calls share this process's owner id, so prove exclusivity with a foreign holder instead.
    expect(results.every((r) => r === 'done')).toBe(true);
    const { prisma } = await import('@/server/db');
    await prisma().setting.create({ data: { key: 'lock:held', value: JSON.stringify({ owner: 'other-worker', until: Date.now() + 60_000 }) } });
    expect(isLocked(await withLock('held', 10_000, slow))).toBe(true);
  });

  it('gives a work item to exactly one of many concurrent workers', async () => {
    const { prisma } = await import('@/server/db');
    const { claimWorkItem } = await import('@/modules/org/server/engine');
    const item = await prisma().workItem.create({ data: { title: 'Race', status: 'queued' } });
    const wins = await Promise.all(Array.from({ length: 8 }, (_, i) => claimWorkItem(item.id, `w${i}`)));
    expect(wins.filter(Boolean)).toHaveLength(1);
  });

  it('fails only jobs whose process stopped sending heartbeats', async () => {
    const { prisma, disconnectDb, ensureDb } = await import('@/server/db');
    const fresh = await prisma().job.create({ data: { type: 'import', status: 'running' } });
    const dead = await prisma().job.create({ data: { type: 'import', status: 'running' } });
    // Through Prisma, which stores UTC; raw SQL with now() would follow the server's TimeZone setting.
    await prisma().job.update({ where: { id: dead.id }, data: { updatedAt: new Date(Date.now() - 10 * 60_000) } });
    await disconnectDb();
    await ensureDb();
    expect((await prisma().job.findUniqueOrThrow({ where: { id: fresh.id } })).status).toBe('running');
    expect((await prisma().job.findUniqueOrThrow({ where: { id: dead.id } })).status).toBe('failed');
  });

  it('stores people, sessions and tokens and enforces database rate limits atomically on Postgres', async () => {
    const { inviteUser } = await import('@/server/auth/people');
    const { createUserSession, resolveSession } = await import('@/server/auth/sessions');
    const { createApiToken, resolveApiToken } = await import('@/server/auth/tokens');
    const { resolveApprover } = await import('@/server/auth/approvers');
    const { checkRateLimit } = await import('@/server/auth/rate-limit');
    const { prisma } = await import('@/server/db');
    const tag = `pg-${Date.now().toString(36)}`;
    const dept = await prisma().department.create({ data: { key: `${tag}-dept`, name: 'Postgres Dept', nameAr: 'قسم' } });
    const user = await inviteUser({ email: `${tag}@Example.com`, name: 'PG User', memberships: [{ departmentId: dept.id, level: 'manager' }] });
    expect(user.email).toBe(`${tag}@example.com`);
    expect(await resolveApprover({ departmentId: dept.id, namedUserId: user.id })).toBe(user.id);
    const session = await createUserSession(user.id, 'postgres-test');
    expect((await resolveSession(session.token))?.userId).toBe(user.id);
    const token = await createApiToken(user.id, { name: 'PG token', kind: 'agent' });
    expect((await resolveApiToken(token.token))?.user.id).toBe(user.id);

    // Concurrent atomic upsert: 6 calls with limit 3 -> exactly 3 allowed, final count 6.
    const key = `pg-rate-${tag}`;
    const results = await Promise.all(Array.from({ length: 6 }, () => checkRateLimit(key, 3, 60_000)));
    expect(results.filter((r) => r.allowed)).toHaveLength(3);
    expect(Math.max(...results.map((r) => r.count))).toBe(6);
    await prisma().rateLimitBucket.delete({ where: { key } });
  });

  it('ingests connector sessions with user attribution, indexes them for search and enforces capture policy', async () => {
    const { inviteUser } = await import('@/server/auth/people');
    const { ingestConnectorRecord } = await import('@/server/connector/ingest');
    const { setCompanyCapturePolicy } = await import('@/server/connector/policy');
    const { searchEvents } = await import('@/server/search');
    const { issueRunToken, resolveRunToken } = await import('@/server/runs/tokens');
    const { prisma } = await import('@/server/db');
    const tag = `pg-conn-${Date.now().toString(36)}`;
    const user = await inviteUser({ email: `${tag}@example.com`, memberships: [{ departmentId: null, level: 'member' }] });
    const actor = { kind: 'user' as const, isAdmin: false, label: user.email, userId: user.id, email: user.email, memberships: [{ departmentId: null, level: 'member' }] };
    await setCompanyCapturePolicy('full');
    const secret = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
    const stored = await ingestConnectorRecord(actor, { source: 'api', agent: 'claude-code', session: `${tag}-sess`, payload: { kind: 'prompt', text: `Postgres connector billing search ${secret}` } });
    const row = await prisma().session.findUniqueOrThrow({ where: { id: stored.sessionId }, include: { events: true } });
    expect(row.userId).toBe(user.id);
    expect(row.events[0].text).not.toContain(secret);
    const hits = await searchEvents('connector billing');
    // Session visibility filter (auth/visibility.ts) with $n placeholders after the query parameter.
    expect((await searchEvents('connector billing', { userIds: [user.id], agent: 'claude-code' })).total).toBeGreaterThan(0);
    expect((await searchEvents('connector billing', { userIds: ['someone-else', 'another'] })).total).toBe(0);
    expect((await searchEvents('connector billing', { userIds: [] })).total).toBe(0);
    expect(hits.hits.some((h) => h.sessionId === stored.sessionId)).toBe(true);
    await setCompanyCapturePolicy('summaries');
    await expect(ingestConnectorRecord(actor, { source: 'api', agent: 'claude-code', session: `${tag}-2`, payload: { kind: 'prompt', text: 'full' } })).rejects.toMatchObject({ status: 403 });
    await setCompanyCapturePolicy('full');
    const work = await prisma().workItem.create({ data: { title: 'PG run', status: 'running' } });
    const run = await prisma().run.create({ data: { workItemId: work.id, purpose: 'work', executor: 'codex' } });
    const issued = await issueRunToken(run.id);
    expect((await resolveRunToken(issued.token))?.runId).toBe(run.id);
  });

  it('waits for human seats, builds the inbox and delivers outbound notifications on Postgres', async () => {
    const { inviteUser } = await import('@/server/auth/people');
    const { prisma } = await import('@/server/db');
    const { getInbox, getInboxCounts } = await import('@/server/inbox');
    const { recordMentions } = await import('@/server/mentions');
    const { submitHumanTask } = await import('@/modules/org/server/engine');
    const { notify } = await import('@/server/audit');
    const { setCompanyNotify, processOutboundNotifications } = await import('@/server/notify/outbound');
    const tag = `pg-p5-${Date.now().toString(36)}`;
    const dept = await prisma().department.create({ data: { key: `${tag}-dept`, name: 'Together', nameAr: 'معًا' } });
    const human = await inviteUser({ email: `${tag}-human@example.com`, name: 'PG Human', memberships: [{ departmentId: dept.id, level: 'manager' }] });
    const author = await inviteUser({ email: `${tag}-author@example.com`, name: 'PG Author', memberships: [{ departmentId: dept.id, level: 'member' }] });
    const role = await prisma().role.create({ data: { key: `${tag}_role`, departmentId: dept.id, title: 'PG Writer', titleAr: 'كاتب', level: 'worker', kind: 'human', userId: human.id, instructions: 'Write.' } });
    const item = await prisma().workItem.create({
      data: {
        title: 'Postgres human brief',
        kind: 'task',
        type: 'document',
        status: 'waiting_human',
        departmentId: dept.id,
        roleKey: role.key,
        assigneeUserId: human.id,
        evidence: JSON.stringify({ humanStage: 'work' }),
      },
    });
    await recordMentions({ text: `@${human.email} please review the brief`, authorUserId: author.id });
    const actor = { kind: 'user' as const, isAdmin: false, label: human.email, userId: human.id, email: human.email, memberships: [{ departmentId: dept.id, level: 'manager' }] };
    const before = await getInbox(actor);
    expect(before.counts).toMatchObject({ tasks: 1, mentions: 1, reviews: 0 });
    expect(before.tasks.rows.map((r) => r.id)).toContain(item.id);

    const submitted = await submitHumanTask(item.id, actor, { action: 'submit', result: 'Postgres deliverable' });
    expect(submitted.message).toBeTruthy();
    const after = await prisma().workItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(after.status).toBe('owner_review');
    const decision = await prisma().decisionRequest.findFirstOrThrow({ where: { workItemId: item.id, status: 'pending' } });
    expect(decision.assigneeUserId).toBe(human.id);
    expect((await getInboxCounts(human.id)).decisions).toBe(1);
    expect((await getInboxCounts(human.id)).tasks).toBe(0);

    const prevKey = process.env.DEVCONTINUITY_VAULT_KEY;
    process.env.DEVCONTINUITY_VAULT_KEY = Buffer.alloc(32, 9).toString('base64');
    try {
      await setCompanyNotify({ slackUrl: 'https://hooks.slack.com/services/T9/B9/PG' });
      await notify('info', 'Postgres notification', 'Body', '/inbox');
      const queued = await prisma().outboundNotification.findMany({ where: { channel: 'slack', recipient: 'company' }, orderBy: { createdAt: 'desc' }, take: 1 });
      expect(queued).toHaveLength(1);
      expect(queued[0].payload).toContain('Postgres notification');
      const fetchImpl = (async () => new Response('ok', { status: 200 })) as typeof fetch;
      const result = await processOutboundNotifications({ fetchImpl, now: new Date(Date.now() + 2000) });
      expect(result.sent).toBe(1);
      expect((await prisma().outboundNotification.findUniqueOrThrow({ where: { id: queued[0].id } })).status).toBe('sent');
    } finally {
      if (prevKey === undefined) delete process.env.DEVCONTINUITY_VAULT_KEY;
      else process.env.DEVCONTINUITY_VAULT_KEY = prevKey;
    }
  });

  it('configures setup, templates, CSV people import, policies and YAML configuration on Postgres', async () => {
    const { stringify, parse } = await import('yaml');
    const { updateSetup, getSetupState } = await import('@/server/setup');
    const { importPeopleCsv } = await import('@/server/auth/people-csv');
    const { applyOrgTemplate } = await import('@/modules/org/server/templates');
    const { setCompanyPolicies, getCompanyPolicies } = await import('@/modules/org/server/policies');
    const { exportOrgConfig, previewOrgConfig, applyOrgConfig } = await import('@/modules/org/server/config-file');
    const { getSetting, prisma } = await import('@/server/db');
    const tag = `pg-p6-${Date.now().toString(36)}`;
    expect((await updateSetup({ companyName: 'PG Company' })).companyName).toBe('PG Company');
    expect((await getSetupState()).companyName).toBe('PG Company');

    const template = await applyOrgTemplate('e-commerce');
    expect(template.rolesCreated).toBeGreaterThan(0);
    const templateDept = await prisma().department.findUniqueOrThrow({ where: { key: 'ecom_operations' } });

    const csv = `name,email,department,title,manager\nPG Person ${tag},${tag}@example.com,${templateDept.key},Store Coordinator,`;
    const imported = await importPeopleCsv({ csv, dryRun: false });
    expect(imported.ok).toBe(true);
    expect(imported.createdUsers).toBe(1);
    expect(imported.createdRoles).toBe(1);
    expect(imported.updatedRoles).toBe(0);
    const person = await prisma().user.findUniqueOrThrow({ where: { email: `${tag}@example.com` }, include: { memberships: { include: { department: { select: { key: true } } } } } });
    expect(person.memberships.some((m) => m.department?.key === templateDept.key && m.level === 'member')).toBe(true);

    const policies = await setCompanyPolicies({ allowedExecutors: ['api'], autonomyLimit: 'L1', departmentKillSwitches: { [templateDept.key]: true } });
    expect(policies.policies.autonomyLimit).toBe('L1');
    expect((await getCompanyPolicies()).departmentKillSwitches[templateDept.key]).toBe(true);

    const exported = await exportOrgConfig();
    expect(exported.yaml).toContain('version: 1');
    const doc = parse(exported.yaml) as { company: { name: string; aiBudget: { monthlyCapUsd: number }; policies: { departmentKillSwitches: Record<string, boolean> } } };
    doc.company.name = 'PG Config Company';
    doc.company.aiBudget.monthlyCapUsd = 88;
    doc.company.policies.departmentKillSwitches = {};
    const text = stringify(doc, { lineWidth: 120 });
    const preview = await previewOrgConfig(text);
    expect(preview.changes.some((c) => c.entity === 'company' && c.action === 'update')).toBe(true);
    await expect(applyOrgConfig(text, preview.hash)).resolves.toMatchObject({ hash: preview.hash });
    expect(await getSetting('companyName', '')).toBe('PG Config Company');
    const after = await previewOrgConfig(text);
    expect(after.changes).toEqual([]);
  });
});
