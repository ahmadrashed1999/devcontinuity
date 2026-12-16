import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * Phase 6: setup wizard state, CSV people import with human seats, role catalog, organization
 * templates, YAML configuration export/preview/apply, and company policies (allowed agents,
 * autonomy limits, department budgets, per-department kill switches and engine enforcement).
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-p6-'));
process.env.DEVCONTINUITY_DATA_DIR = path.join(tmp, 'data');
fs.mkdirSync(process.env.DEVCONTINUITY_DATA_DIR, { recursive: true });
const dbFile = path.join(process.env.DEVCONTINUITY_DATA_DIR, 'devcontinuity.db');

beforeAll(async () => {
  execSync('npx prisma migrate deploy', { env: { ...process.env, DATABASE_URL: `file:${dbFile.replace(/\\/g, '/')}` }, stdio: 'ignore' });
  const { ensureDb, setSetting } = await import('@/server/db');
  await ensureDb();
  await setSetting('features', { aiOrg: true });
  vi.stubEnv('DEVCONTINUITY_MODE', 'server');
  vi.stubEnv('DEVCONTINUITY_API_TOKEN', 'e'.repeat(64));
  vi.stubEnv('DEVCONTINUITY_SMTP_HOST', 'smtp.invalid');
  vi.stubEnv('DEVCONTINUITY_SMTP_FROM', 'ai@example.com');
}, 180_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  const { disconnectDb } = await import('@/server/db');
  await disconnectDb();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

let n = 0;
const uniq = (p: string) => `${p}-${++n}-${Date.now().toString(36)}`;
const key = (p: string) => `${p}_${++n}_${Date.now().toString(36)}`.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40);
const email = (p = 'user') => `${uniq(p)}@example.com`;
const breakglass = () => 'e'.repeat(64);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(method: string, p: string, body?: unknown, token = breakglass()) {
  const { NextRequest } = await import('next/server');
  const { dispatch } = await import('@/app/api/[...path]/route');
  return dispatch(
    method,
    new NextRequest(`http://localhost/api/${p}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    { params: Promise.resolve({ path: p.split('?')[0].split('/') }) },
  );
}

describe('setup state', () => {
  it('saves company name, validates sign-in methods and completes setup', async () => {
    const { getSetupState, updateSetup } = await import('@/server/setup');
    const initial = await getSetupState();
    expect(initial.mode).toBe('server');
    expect(initial.signIn.magicLink).toBe(true);
    expect(initial.companyName).toBe('');
    await expect(updateSetup({ complete: true })).rejects.toMatchObject({ status: 400 });
    await expect(updateSetup({ signInMethod: 'oidc' })).rejects.toMatchObject({ status: 400 });
    const saved = await updateSetup({ companyName: 'Acme Company', signInMethod: 'magic' });
    expect(saved.companyName).toBe('Acme Company');
    expect(saved.signInMethod).toBe('magic');
    const done = await updateSetup({ complete: true });
    expect(done.setupCompletedAt).toBeTruthy();
    const res = await call('GET', 'setup');
    expect(res.status).toBe(200);
    const json = (await res.json()) as { companyName: string; signInMethod: string; org: { aiOrg: boolean } };
    expect(json.companyName).toBe('Acme Company');
    expect(json.signInMethod).toBe('magic');
    expect(json.org.aiOrg).toBe(true);
    const updated = await call('PUT', 'setup', { companyName: 'Acme Ltd' });
    expect(updated.status).toBe(200);
    expect(((await updated.json()) as { companyName: string }).companyName).toBe('Acme Ltd');
  });
});

describe('CSV people import', () => {
  it('parses quoted CSV fields, imports people with memberships and human seats, and resolves managers', async () => {
    const { parseCsv, importPeopleCsv } = await import('@/server/auth/people-csv');
    const { prisma } = await import('@/server/db');
    const parsed = parseCsv('\uFEFFname,email,department,title,manager\r\n"Dana, Ali",dana@example.com,Marketing,"Content Writer",\r\nOmar,omar@example.com,Support,Support Lead,dana@example.com\r\n');
    expect(parsed.headers).toEqual(['name', 'email', 'department', 'title', 'manager']);
    expect(parsed.rows[0].name).toBe('Dana, Ali');

    const dept = await prisma().department.create({ data: { key: key('mk'), name: 'Marketing', nameAr: 'تسويق' } });
    const csv = [
      'name,email,department,title,manager',
      'Dana Ali,dana.one@example.com,Marketing,Content Writer,',
      'Omar Hassan,omar.one@example.com,Support,Support Lead,dana.one@example.com',
    ].join('\n');
    const preview = await importPeopleCsv({ csv, dryRun: true });
    expect(preview.ok).toBe(true);
    expect(preview.dryRun).toBe(true);
    expect(preview.rows.map((r) => r.action)).toEqual(['create', 'create']);
    expect(await prisma().user.count({ where: { email: { in: ['dana.one@example.com', 'omar.one@example.com'] } } })).toBe(0);

    const applied = await importPeopleCsv({ csv });
    expect(applied.ok).toBe(true);
    expect(applied.createdUsers).toBe(2);
    expect(applied.createdRoles).toBe(2);
    expect(applied.createdDepartments).toBe(1);
    const dana = await prisma().user.findUniqueOrThrow({ where: { email: 'dana.one@example.com' }, include: { memberships: { include: { department: { select: { key: true } } } } } });
    const omar = await prisma().user.findUniqueOrThrow({ where: { email: 'omar.one@example.com' }, include: { memberships: { include: { department: { select: { key: true } } } } } });
    expect(dana.memberships.some((m) => m.department?.key === dept.key && m.level === 'member')).toBe(true);
    const danaRole = await prisma().role.findFirstOrThrow({ where: { userId: dana.id, kind: 'human' } });
    const omarRole = await prisma().role.findFirstOrThrow({ where: { userId: omar.id, kind: 'human' } });
    expect(danaRole.departmentId).toBe(dept.id);
    expect(omarRole.reportsToKey).toBe(danaRole.key);
    const supportDept = await prisma().department.findUniqueOrThrow({ where: { id: omarRole.departmentId } });
    expect(supportDept.name).toBe('Support');

    const again = await importPeopleCsv({ csv, dryRun: true });
    expect(again.ok).toBe(true);
    expect(again.rows.map((r) => r.action)).toEqual(['unchanged', 'unchanged']);

    const bad = await importPeopleCsv({
      csv: 'name,email,department,title,manager\nBad,not-an-email,Marketing,Writer,\nBad2,dana.one@example.com,UnknownDept,Writer,missing@example.com\n,dup@example.com,Marketing,,x',
      dryRun: true,
    });
    expect(bad.ok).toBe(false);
    expect(bad.errors).toBeGreaterThanOrEqual(2);
    expect(bad.rows.every((r) => r.errors.length > 0)).toBe(true);

    const api = await call('POST', 'people/import', { csv, dryRun: true });
    expect(api.status).toBe(200);
    expect(((await api.json()) as { ok: boolean }).ok).toBe(true);
  });

  it('imports people whose manager has an account but no seat (the admin doing the import), with a warning', async () => {
    const { importPeopleCsv } = await import('@/server/auth/people-csv');
    const { prisma } = await import('@/server/db');
    await prisma().user.create({ data: { email: 'boss.noseat@example.com', name: 'Boss', status: 'active' } });
    const res = await importPeopleCsv({ csv: 'name,email,department,title,manager\nSara,sara.noseat@example.com,Marketing,Writer,boss.noseat@example.com' });
    expect(res.ok).toBe(true);
    expect(res.rows[0].warnings.join(' ')).toContain('no seat');
    const sara = await prisma().user.findUniqueOrThrow({ where: { email: 'sara.noseat@example.com' } });
    expect((await prisma().role.findFirstOrThrow({ where: { userId: sara.id, kind: 'human' } })).reportsToKey).toBeNull();
  });
});

describe('role catalog, templates and company policies', () => {
  it('adds catalog roles and applies templates idempotently', async () => {
    const { ROLE_CATALOG, applyCatalogRole, applyOrgTemplate, getOrgTemplates } = await import('@/modules/org/server/templates');
    const { prisma } = await import('@/server/db');
    expect(ROLE_CATALOG.some((r) => r.title === 'Accountant')).toBe(true);
    expect(ROLE_CATALOG.some((r) => r.title === 'QA Engineer')).toBe(true);
    expect(ROLE_CATALOG.some((r) => r.title === 'Recruiter')).toBe(true);
    const dept = await prisma().department.create({ data: { key: key('cat'), name: 'Catalog Dept', nameAr: 'قسم' } });
    const first = await applyCatalogRole({ catalogId: 'accountant', departmentId: dept.id });
    expect(first.role).toMatchObject({ kind: 'agent', executor: 'api', level: 'worker', departmentId: dept.id });
    expect(first.role.key).toMatch(/^catalog_accountant/);
    const second = await applyCatalogRole({ catalogId: 'accountant', departmentId: dept.id });
    expect(second.role.key).not.toBe(first.role.key);

    const listed = await getOrgTemplates();
    expect(listed.map((t) => t.id)).toEqual(['software-company', 'agency', 'e-commerce']);
    const agency = await applyOrgTemplate('agency');
    expect(agency.departmentsCreated).toBeGreaterThanOrEqual(3);
    expect(agency.rolesCreated).toBeGreaterThanOrEqual(8);
    expect(await prisma().role.findUnique({ where: { key: 'agency_account_manager' } })).toBeTruthy();
    expect(await prisma().role.findUnique({ where: { key: 'ceo' } })).toBeTruthy();
    const again = await applyOrgTemplate('agency');
    expect(again.rolesCreated).toBe(0);
    expect(again.departmentsCreated).toBe(0);
    expect(again.skipped).toBe(agency.rolesCreated);

    const { setCompanyPolicies } = await import('@/modules/org/server/policies');
    await setCompanyPolicies({ allowedExecutors: ['api'], autonomyLimit: 'L1' });
    const software = await applyOrgTemplate('software-company');
    expect(software.rolesCreated).toBeGreaterThan(0);
    const backend = await prisma().role.findUniqueOrThrow({ where: { key: 'sw_backend_dev' } });
    expect(backend.autonomy).toBe('L1');
    await setCompanyPolicies({ allowedExecutors: ['claude-code'], autonomyLimit: 'L1' });
    await expect(applyCatalogRole({ catalogId: 'recruiter', departmentId: dept.id })).rejects.toMatchObject({ status: 400 });
    await setCompanyPolicies({ allowedExecutors: null, autonomyLimit: 'L3' });
  });

  it('enforces allowed agents and autonomy limits on role APIs, clamps roles and honours department kill switches', async () => {
    const { prisma, setSetting, parseJson } = await import('@/server/db');
    const { inviteUser } = await import('@/server/auth/people');
    const { setCompanyPolicies, getCompanyPolicies, killedDepartmentIds, isDepartmentKilled } = await import('@/modules/org/server/policies');
    const { tick } = await import('@/modules/org/server/engine');
    await setSetting('killSwitch', false);
    const dept = await prisma().department.create({ data: { key: key('pol'), name: 'Policy Dept', nameAr: 'سياسات' } });
    await setCompanyPolicies({ allowedExecutors: ['api'], autonomyLimit: 'L1' });
    const deniedExec = await call('POST', 'roles', { key: key('r'), departmentId: dept.id, title: 'CLI Dev', executor: 'claude-code' });
    expect(deniedExec.status).toBe(400);
    const deniedAutonomy = await call('POST', 'roles', { key: key('r'), departmentId: dept.id, title: 'High', executor: 'api', autonomy: 'L2' });
    expect(deniedAutonomy.status).toBe(400);
    const allowed = await call('POST', 'roles', { key: key('r'), departmentId: dept.id, title: 'API Dev', executor: 'api', autonomy: 'L1' });
    expect(allowed.status).toBe(201);

    const high = await prisma().role.create({ data: { key: key('high'), departmentId: dept.id, title: 'High', titleAr: 'عالٍ', level: 'worker', executor: 'api', instructions: 'x', autonomy: 'L3' } });
    const lowered = await setCompanyPolicies({ autonomyLimit: 'L1' });
    expect(lowered.changedRoles).toBeGreaterThanOrEqual(1);
    expect((await prisma().role.findUniqueOrThrow({ where: { id: high.id } })).autonomy).toBe('L1');

    // Per-department kill switch pauses queued work in that department only.
    const user = await inviteUser({ email: email('killed'), memberships: [{ departmentId: dept.id, level: 'member' }] });
    const human = await prisma().role.create({ data: { key: key('hum'), departmentId: dept.id, title: 'Human', titleAr: 'بشري', level: 'worker', kind: 'human', userId: user.id, instructions: 'x' } });
    const item = await prisma().workItem.create({ data: { title: 'Paused work', kind: 'task', type: 'document', status: 'queued', departmentId: dept.id, roleKey: human.key } });
    await setCompanyPolicies({ departmentKillSwitches: { [dept.key]: true } });
    expect((await getCompanyPolicies()).departmentKillSwitches[dept.key]).toBe(true);
    expect(await killedDepartmentIds()).toContain(dept.id);
    expect(await isDepartmentKilled(dept.id)).toBe(true);
    await tick();
    await sleep(120);
    expect((await prisma().workItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe('queued');
    await setCompanyPolicies({ departmentKillSwitches: {} });
    expect(await isDepartmentKilled(dept.id)).toBe(false);
    await tick();
    let after = await prisma().workItem.findUniqueOrThrow({ where: { id: item.id } });
    for (let i = 0; i < 40 && after.status !== 'waiting_human'; i++) {
      await sleep(25);
      after = await prisma().workItem.findUniqueOrThrow({ where: { id: item.id } });
    }
    expect(after.status).toBe('waiting_human');

    // Existing roles using a policy-blocked executor fail cleanly in the engine.
    await setCompanyPolicies({ allowedExecutors: ['api'], autonomyLimit: 'L1', departmentKillSwitches: {} });
    const cliRole = await prisma().role.create({ data: { key: key('cli'), departmentId: dept.id, title: 'CLI', titleAr: 'أداة', level: 'worker', executor: 'claude-code', instructions: 'x', autonomy: 'L1' } });
    const cliItem = await prisma().workItem.create({ data: { title: 'Blocked CLI work', kind: 'task', type: 'document', status: 'queued', departmentId: dept.id, roleKey: cliRole.key } });
    await tick();
    let failed = await prisma().workItem.findUniqueOrThrow({ where: { id: cliItem.id } });
    for (let i = 0; i < 200 && (failed.status === 'queued' || failed.status === 'running'); i++) {
      await sleep(25);
      failed = await prisma().workItem.findUniqueOrThrow({ where: { id: cliItem.id } });
    }
    expect(failed.status).toBe('failed');
    expect(parseJson<{ ownerMessage?: string }>(failed.evidence, {}).ownerMessage).toMatch(/not allowed by company policy/);
    await prisma().role.update({ where: { id: cliRole.id }, data: { executor: 'api' } });
    await setCompanyPolicies({ allowedExecutors: null, autonomyLimit: 'L3', departmentKillSwitches: {} });
  });
});

describe('YAML configuration file', () => {
  it('exports, previews a diff, rejects stale hashes and applies atomically', async () => {
    const { stringify, parse } = await import('yaml');
    const { exportOrgConfig, previewOrgConfig, applyOrgConfig } = await import('@/modules/org/server/config-file');
    const { prisma, getSetting } = await import('@/server/db');
    const exported = await exportOrgConfig();
    expect(exported.yaml).toContain('version: 1');
    const doc = parse(exported.yaml) as Record<string, unknown> & {
      company: { name: string; aiBudget: { monthlyCapUsd: number; warnAtUsd: number }; policies: { allowedExecutors: string[] | null; autonomyLimit: string; departmentKillSwitches: Record<string, boolean> } };
      departments: Record<string, unknown>[];
      people: Record<string, unknown>[];
      agents: { custom: Record<string, unknown>[] };
      roles: Record<string, unknown>[];
    };
    const dkey = key('yaml');
    const rkey = key('yrole');
    const ukey = key('yhuman');
    const personEmail = email('yaml');
    doc.company.name = 'Phase Six Co';
    doc.company.aiBudget.monthlyCapUsd = 77;
    doc.company.policies.allowedExecutors = ['api'];
    doc.company.policies.autonomyLimit = 'L1';
    doc.company.policies.departmentKillSwitches[dkey] = true;
    doc.departments.push({ key: dkey, name: 'YAML Dept', nameAr: 'قسم', description: 'From YAML', budgetUsd: 25, enabled: true, sort: 700 });
    doc.agents.custom.push({ key: 'yaml-agent', name: 'YAML Agent', command: 'echo', args: [], input: 'stdin' });
    doc.people.push({ email: personEmail, name: 'Yaml Person', isAdmin: false, status: 'active', memberships: [{ department: dkey, level: 'member' }] });
    doc.roles.push({ key: rkey, department: dkey, title: 'YAML Agent', titleAr: 'وكيل', level: 'worker', kind: 'agent', user: null, reportsTo: null, executor: 'api', modelRoute: 'worker', instructions: 'Do YAML work.', autonomy: 'L1', allowedCommands: [], enabled: true, sort: 10 });
    doc.roles.push({ key: ukey, department: dkey, title: 'YAML Person', titleAr: 'شخص', level: 'worker', kind: 'human', user: personEmail, reportsTo: null, executor: 'api', modelRoute: 'worker', instructions: '', autonomy: 'L1', allowedCommands: [], enabled: true, sort: 20 });
    const text = stringify(doc, { lineWidth: 120 });

    const preview = await previewOrgConfig(text);
    expect(preview.summary.create).toBeGreaterThanOrEqual(4);
    expect(preview.summary.update).toBeGreaterThanOrEqual(2);
    expect(preview.changes.some((c) => c.entity === 'role' && c.key === rkey && c.action === 'create')).toBe(true);
    expect(preview.changes.some((c) => c.entity === 'person' && c.key === personEmail && c.action === 'create')).toBe(true);
    expect(preview.changes.some((c) => c.entity === 'agent' && c.key === 'custom:yaml-agent' && c.action === 'create')).toBe(true);
    expect(preview.changes.some((c) => c.entity === 'department' && c.key === dkey)).toBe(true);

    await expect(applyOrgConfig(text, 'stale-hash')).rejects.toMatchObject({ status: 409 });
    const applied = await applyOrgConfig(text, preview.hash);
    expect(applied.summary.create).toBeGreaterThanOrEqual(4);
    expect(applied.changedRoles).toBeGreaterThanOrEqual(0);
    expect(await getSetting('companyName', '')).toBe('Phase Six Co');
    expect(await prisma().department.findUniqueOrThrow({ where: { key: dkey } })).toMatchObject({ name: 'YAML Dept', budgetUsd: 25, sort: 700 });
    const person = await prisma().user.findUniqueOrThrow({ where: { email: personEmail }, include: { memberships: { include: { department: { select: { key: true } } } } } });
    expect(person.memberships.some((m) => m.department?.key === dkey && m.level === 'member')).toBe(true);
    const humanRole = await prisma().role.findUniqueOrThrow({ where: { key: ukey } });
    expect(humanRole).toMatchObject({ kind: 'human', userId: person.id });
    const agentRole = await prisma().role.findUniqueOrThrow({ where: { key: rkey } });
    expect(agentRole).toMatchObject({ kind: 'agent', departmentId: (await prisma().department.findUniqueOrThrow({ where: { key: dkey } })).id });
    expect(await getSetting<string[]>('customExecutors', [])).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'yaml-agent', command: 'echo' })]));
    const { getCompanyPolicies } = await import('@/modules/org/server/policies');
    const policies = await getCompanyPolicies();
    expect(policies.allowedExecutors).toEqual(['api']);
    expect(policies.autonomyLimit).toBe('L1');
    expect(policies.departmentKillSwitches[dkey]).toBe(true);

    const noChanges = await previewOrgConfig(text);
    expect(noChanges.changes).toEqual([]);
    expect(noChanges.summary).toMatchObject({ create: 0, update: 0, remove: 0 });

    // Removing the custom agent from the file shows a remove and applies it.
    doc.agents.custom = [];
    doc.company.policies.departmentKillSwitches = {};
    const removeText = stringify(doc, { lineWidth: 120 });
    const removePreview = await previewOrgConfig(removeText);
    expect(removePreview.changes.some((c) => c.entity === 'agent' && c.key === 'custom:yaml-agent' && c.action === 'remove')).toBe(true);
    await applyOrgConfig(removeText, removePreview.hash);
    expect(await getSetting('customExecutors', [])).toEqual([]);

    // Validation errors are readable and stop before writing.
    await expect(previewOrgConfig('version: 2\ndepartments: []')).rejects.toMatchObject({ status: 400 });
    const bad = parse(removeText) as typeof doc;
    bad.roles.push({ key: 'broken_role', department: 'missing_dept', title: 'Broken', autonomy: 'L2', kind: 'agent', executor: 'nope' });
    await expect(previewOrgConfig(stringify(bad))).rejects.toThrow(/Invalid organization file|unknown department|unknown executor/);
    bad.roles.pop();
    bad.roles.push({ key: 'over_limit', department: dkey, title: 'Over', autonomy: 'L2', kind: 'agent', executor: 'api' });
    await expect(previewOrgConfig(stringify(bad))).rejects.toThrow(/exceeds the company limit/);
    bad.roles.pop();
    bad.roles.push({ key: 'not_allowed', department: dkey, title: 'Not allowed', autonomy: 'L1', kind: 'agent', executor: 'claude-code' });
    await expect(previewOrgConfig(stringify(bad))).rejects.toThrow(/not in company allowedExecutors/);

    const viaApi = await call('GET', 'org/config');
    expect(viaApi.status).toBe(200);
    expect(((await viaApi.json()) as { yaml: string }).yaml).toContain('version: 1');
    const apiPreview = await call('POST', 'org/config/preview', { yaml: removeText });
    expect(apiPreview.status).toBe(200);
    expect(((await apiPreview.json()) as { changes: unknown[] }).changes).toEqual([]);
  });
});
