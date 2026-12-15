import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * Phase 4: company connector config, privacy filters, ingest attribution and policy, remote MCP
 * permissions, run-scoped tokens and isolated ECS runs (mocked ECS client).
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-conn-'));
process.env.DEVCONTINUITY_DATA_DIR = path.join(tmp, 'data');
fs.mkdirSync(process.env.DEVCONTINUITY_DATA_DIR, { recursive: true });
const dbFile = path.join(process.env.DEVCONTINUITY_DATA_DIR, 'devcontinuity.db');

beforeAll(async () => {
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

describe('connector config', () => {
  it('normalizes the server URL, validates tokens and writes owner-only config', async () => {
    const { normalizeServerUrl, validateConnectorToken, writeConnectorConfig, readConnectorConfig, clearConnectorConfig, connectorConfigPath } = await import('@/server/connector/config');
    expect(normalizeServerUrl('https://ai.company.com/')).toBe('https://ai.company.com');
    expect(normalizeServerUrl('http://localhost:3210/')).toBe('http://localhost:3210');
    expect(() => normalizeServerUrl('http://ai.company.com')).toThrow(/https/);
    expect(() => normalizeServerUrl('https://user:pass@ai.company.com')).toThrow(/credentials/);
    expect(() => normalizeServerUrl('https://ai.company.com/?x=1')).toThrow(/query/);
    expect(() => validateConnectorToken('short')).toThrow(/Invalid connector token/);
    const token = `dcpat_${'a'.repeat(43)}`;
    const config = writeConnectorConfig({ serverUrl: 'https://ai.company.com/', token, privacy: { mode: 'summaries' }, privateProjects: ['**/secret/**'] });
    expect(config.serverUrl).toBe('https://ai.company.com');
    expect(config.privacy?.mode).toBe('summaries');
    expect(config.privateProjects).toEqual(['**/secret/**']);
    expect(readConnectorConfig()).toMatchObject({ serverUrl: 'https://ai.company.com', token, privacy: { mode: 'summaries' } });
    if (process.platform !== 'win32') expect(fs.statSync(connectorConfigPath()).mode & 0o777).toBe(0o600);
    expect(clearConnectorConfig()).toBe(true);
    expect(readConnectorConfig()).toBeNull();
  });
});

describe('privacy filters', () => {
  const secret = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
  it('redacts secrets, drops private projects and strips transcripts in summaries mode', async () => {
    const { filterUploadRecord, isPrivateProject } = await import('@/server/connector/privacy');
    expect(isPrivateProject('/home/dana/secret/app', ['**/secret/**'])).toBe(true);
    expect(isPrivateProject('/home/dana/work/app', ['**/secret/**'])).toBe(false);
    expect(isPrivateProject('C:\\work\\private-app', ['c:/work/private-*'])).toBe(true);
    const record = { source: 'api', agent: 'claude-code', session: 's1', cwd: '/home/dana/work/app', payload: { kind: 'prompt', text: `Fix billing with ${secret}`, apiKey: secret } };
    const priv = filterUploadRecord(record, { mode: 'full', privateProjects: ['**/secret/**'] });
    expect(priv).not.toBeNull();
    expect(JSON.stringify(priv)).not.toContain(secret);
    expect(JSON.stringify(priv)).toContain('[REDACTED:anthropic-key]');
    expect(filterUploadRecord({ ...record, cwd: '/home/dana/secret/app' }, { mode: 'full', privateProjects: ['**/secret/**'] })).toBeNull();

    const summary = filterUploadRecord({ ...record, payload: { kind: 'prompt', text: `Full prompt ${secret}`, summary: 'Worked on billing' } }, { mode: 'summaries' });
    expect(summary?.payload).toMatchObject({ summarized: true, summary: 'Worked on billing' });
    expect(JSON.stringify(summary)).not.toContain('Full prompt');
    expect(JSON.stringify(summary)).not.toContain(secret);

    const hook = await import('../scripts/hook.mjs');
    const hookRecord = hook.filterHookRecordForUpload(
      { source: 'hook', agent: 'claude-code', session: 's1', cwd: '/home/dana/work/app', payload: { hook_event_name: 'UserPromptSubmit', prompt: `Full prompt ${secret}` } },
      { serverUrl: 'https://ai.test', token: 'x', privacy: { mode: 'summaries' }, privateProjects: ['**/secret/**'] },
    );
    expect(hookRecord.payload.summarized).toBe(true);
    expect(JSON.stringify(hookRecord)).not.toContain(secret);
    expect(JSON.stringify(hookRecord)).not.toContain('Full prompt');
    expect(hook.filterHookRecordForUpload({ source: 'hook', agent: 'claude-code', session: 's1', cwd: '/home/dana/secret/app', payload: {} }, { serverUrl: 'https://ai.test', token: 'x', privateProjects: ['**/secret/**'] })).toBeNull();
  });

  it('refuses raw transcripts on the server in summaries-only mode', async () => {
    const { assertUploadAllowed } = await import('@/server/connector/privacy');
    expect(() => assertUploadAllowed('summaries', { kind: 'prompt', text: 'full' })).toThrow(/summaries only/);
    expect(() => assertUploadAllowed('summaries', { kind: 'summary', summarized: true, summary: 'ok' })).not.toThrow();
    expect(() => assertUploadAllowed('full', { kind: 'prompt', text: 'full' })).not.toThrow();
  });
});

describe('server-side ingest', () => {
  it('stores sessions and events attributed to the sending user, redacted and searchable', async () => {
    const { ingestConnectorRecord } = await import('@/server/connector/ingest');
    const { inviteUser } = await import('@/server/auth/people');
    const { setCompanyCapturePolicy } = await import('@/server/connector/policy');
    const { prisma } = await import('@/server/db');
    const { searchEvents } = await import('@/server/search');
    await setCompanyCapturePolicy('full');
    const user = await inviteUser({ email: email('ingest') });
    const actor = { kind: 'user' as const, isAdmin: false, label: user.email, userId: user.id, email: user.email, memberships: [{ departmentId: null, level: 'member' }] };
    const secret = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
    const session = uniq('sess');
    const first = await ingestConnectorRecord(actor, { source: 'api', agent: 'claude-code', session, payload: { kind: 'prompt', text: `Add billing API key ${secret} and fix invoices` } });
    const second = await ingestConnectorRecord(actor, { source: 'api', agent: 'claude-code', session, payload: { kind: 'assistant', text: 'Updated invoice rounding.' } });
    expect(second.sessionId).toBe(first.sessionId);
    const row = await prisma().session.findUniqueOrThrow({ where: { id: first.sessionId }, include: { events: { orderBy: { seq: 'asc' } } } });
    expect(row.userId).toBe(user.id);
    expect(row.events).toHaveLength(2);
    expect(row.events.map((e) => e.kind)).toEqual(['user_message', 'assistant_message']);
    expect(JSON.stringify(row.events)).not.toContain(secret);
    expect(row.events[0].text).toContain('[REDACTED:anthropic-key]');
    const hits = await searchEvents('billing');
    expect(hits.hits.some((h) => h.sessionId === first.sessionId)).toBe(true);
    expect((await searchEvents(secret)).total).toBe(0);
  });

  it('enforces the company summaries-only policy over per-user preferences', async () => {
    const { ingestConnectorRecord } = await import('@/server/connector/ingest');
    const { inviteUser } = await import('@/server/auth/people');
    const { setCompanyCapturePolicy, setUserCapturePreference, getEffectiveCapturePolicy } = await import('@/server/connector/policy');
    const user = await inviteUser({ email: email('policy') });
    const actor = { kind: 'user' as const, isAdmin: false, label: user.email, userId: user.id, email: user.email, memberships: [{ departmentId: null, level: 'member' }] };
    await setCompanyCapturePolicy('summaries');
    await expect(setUserCapturePreference(user.id, 'full')).rejects.toMatchObject({ status: 400 });
    expect((await getEffectiveCapturePolicy(user.id)).effectiveMode).toBe('summaries');
    await expect(ingestConnectorRecord(actor, { source: 'api', agent: 'claude-code', session: uniq('s'), payload: { kind: 'prompt', text: 'raw prompt' } })).rejects.toMatchObject({ status: 403 });
    const ok = await ingestConnectorRecord(actor, { source: 'api', agent: 'claude-code', session: uniq('s'), payload: { kind: 'summary', summarized: true, summary: 'Summarised work' } });
    expect(ok.events).toBe(1);
    // A user may still choose summaries when the company allows full transcripts.
    await setCompanyCapturePolicy('full');
    await setUserCapturePreference(user.id, 'summaries');
    expect((await getEffectiveCapturePolicy(user.id)).effectiveMode).toBe('summaries');
    await expect(ingestConnectorRecord(actor, { source: 'api', agent: 'claude-code', session: uniq('s'), payload: { kind: 'prompt', text: 'raw' } })).rejects.toMatchObject({ status: 403 });
    await setUserCapturePreference(user.id, 'inherit');
    expect((await getEffectiveCapturePolicy(user.id)).effectiveMode).toBe('full');
  });
});

describe('remote MCP over HTTP and shared tools', () => {
  it('requires bearer auth and enforces permissions for tasks and search', async () => {
    const { ensureDb, prisma } = await import('@/server/db');
    await ensureDb();
    const { NextRequest } = await import('next/server');
    const { dispatch } = await import('@/app/api/[...path]/route');
    const { inviteUser } = await import('@/server/auth/people');
    const { createApiToken } = await import('@/server/auth/tokens');
    const { callMcpTool } = await import('@/server/mcp/tools');
    const dept = await prisma().department.create({ data: { key: uniq('mcpdept'), name: 'MCP Dept', nameAr: 'قسم' } });
    const viewer = await inviteUser({ email: email('mcpviewer'), memberships: [{ departmentId: null, level: 'viewer' }] });
    const member = await inviteUser({ email: email('mcpmember'), memberships: [{ departmentId: dept.id, level: 'member' }] });
    const viewerToken = await createApiToken(viewer.id, { name: 'viewer', kind: 'user' });
    const memberToken = await createApiToken(member.id, { name: 'member', kind: 'user' });
    const item = await prisma().workItem.create({ data: { title: 'Prepare MCP report', departmentId: dept.id, kind: 'task', status: 'queued' } });
    const send = (token: string | null, body: unknown) =>
      dispatch(
        'POST',
        new NextRequest('http://localhost/api/mcp', {
          method: 'POST',
          headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ path: ['mcp'] }) },
      );
    const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'vitest', version: '1' } } };
    vi.stubEnv('DEVCONTINUITY_MODE', 'server');
    vi.stubEnv('DEVCONTINUITY_API_TOKEN', 'b'.repeat(64));
    try {
      expect((await send(null, init)).status).toBe(401);
      expect((await send('dcpat_' + 'x'.repeat(43), init)).status).toBe(401);
      const ok = await send(viewerToken.token, init);
      expect(ok.status).toBe(200);
      expect((await ok.text()).length).toBeGreaterThan(10);
      const { revokeApiToken } = await import('@/server/auth/tokens');
      await revokeApiToken(memberToken.record.id);
      expect((await send(memberToken.token, init)).status).toBe(401);
    } finally {
      vi.unstubAllEnvs();
    }

    // Tool permission checks through the shared tool implementation.
    const viewerActor = { kind: 'user' as const, isAdmin: false, label: viewer.email, userId: viewer.id, email: viewer.email, memberships: [{ departmentId: null, level: 'viewer' }] };
    const memberActor = { kind: 'user' as const, isAdmin: false, label: member.email, userId: member.id, email: member.email, memberships: [{ departmentId: dept.id, level: 'member' }] };
    const search = await callMcpTool('search_history', { query: 'billing' }, { actor: viewerActor });
    expect(search).toContain('billing');
    const listed = await callMcpTool('list_tasks', {}, { actor: viewerActor });
    expect(listed).toContain(item.id);
    await expect(callMcpTool('pick_up_task', { id: item.id }, { actor: viewerActor })).rejects.toThrow(/permission|access/i);
    const picked = JSON.parse(await callMcpTool('pick_up_task', { id: item.id }, { actor: memberActor }));
    expect(picked.id).toBe(item.id);
    expect(picked.title).toBe('Prepare MCP report');
    await expect(callMcpTool('post_task_result', { id: item.id, status: 'done', result: 'hijack' }, { actor: viewerActor })).rejects.toThrow(/not assigned|permission/i);
    const posted = await callMcpTool('post_task_result', { id: item.id, status: 'done', result: 'Finished report' }, { actor: memberActor });
    expect(posted).toContain('done');
    const after = await prisma().workItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(after.result).toBe('Finished report');
    expect(after.status).toBe('done');
    expect(after.claimedBy).toBeNull();
  });
});

describe('run-scoped tokens and isolated agent runs', () => {
  it('scopes run tokens to their run, expires them and accepts one redacted report', async () => {
    const { ensureDb, prisma } = await import('@/server/db');
    await ensureDb();
    const { NextRequest } = await import('next/server');
    const { dispatch } = await import('@/app/api/[...path]/route');
    const { inviteUser } = await import('@/server/auth/people');
    const { createApiToken } = await import('@/server/auth/tokens');
    const { issueRunToken, resolveRunToken, revokeRunToken } = await import('@/server/runs/tokens');
    const { can } = await import('@/server/auth/permissions');
    const dept = await prisma().department.create({ data: { key: uniq('runsdept'), name: 'Runs', nameAr: 'تشغيل' } });
    const role = await prisma().role.create({ data: { key: uniq('runsrole'), departmentId: dept.id, title: 'Runner', titleAr: 'منفذ', level: 'worker', instructions: 'Do the task carefully.' } });
    const item = await prisma().workItem.create({ data: { title: 'Implement feature', description: 'Add the widget', departmentId: dept.id, roleKey: role.key, type: 'code', status: 'running' } });
    const run = await prisma().run.create({ data: { workItemId: item.id, roleId: role.id, purpose: 'work', executor: 'claude-code' } });
    const issued = await issueRunToken(run.id);
    const actor = await resolveRunToken(issued.token);
    expect(actor).toMatchObject({ kind: 'run', runId: run.id });
    expect(can(actor, 'run.report')).toBe(true);
    expect(can(actor, 'read')).toBe(false);
    expect(can({ kind: 'user', isAdmin: false, memberships: [{ departmentId: null, level: 'admin' }] }, 'run.report')).toBe(false);
    expect(await resolveRunToken(`dcrun_${'z'.repeat(43)}`)).toBeNull();
    const run2 = await prisma().run.create({ data: { workItemId: item.id, roleId: role.id, purpose: 'work', executor: 'codex' } });
    const short = await issueRunToken(run2.id, -1000);
    expect(await resolveRunToken(short.token)).toBeNull();
    await revokeRunToken(run2.id);

    const user = await inviteUser({ email: email('runuser') });
    const userToken = await createApiToken(user.id, { name: 'user', kind: 'user' });
    vi.stubEnv('DEVCONTINUITY_MODE', 'server');
    vi.stubEnv('DEVCONTINUITY_API_TOKEN', 'c'.repeat(64));
    try {
      const call = (p: string, token: string, init: { method?: string; body?: unknown } = {}) =>
        dispatch(
          init.method ?? 'GET',
          new NextRequest(`http://localhost/api/${p}`, {
            method: init.method ?? 'GET',
            headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
            ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
          }),
          { params: Promise.resolve({ path: p.split('/') }) },
        );
      const ctx = await call(`runs/${run.id}/context`, issued.token);
      expect(ctx.status).toBe(200);
      const ctxJson = (await ctx.json()) as { mode: string; prompt: string; executor: string };
      expect(ctxJson.mode).toBe('code');
      expect(ctxJson.prompt).toContain('Implement feature');
      expect(ctxJson.executor).toBe('claude-code');
      expect((await call(`runs/${run2.id}/context`, issued.token)).status).toBe(403);
      expect((await call(`runs/${run.id}/context`, userToken.token)).status).toBe(403);
      const secret = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
      const report = await call(`runs/${run.id}/report`, issued.token, { method: 'POST', body: { status: 'done', summary: `Done ${secret}`, diff: '+hello', costUsd: 0.5 } });
      expect(report.status).toBe(200);
      const fresh = await prisma().run.findUniqueOrThrow({ where: { id: run.id } });
      expect(fresh.report).toContain('"status":"done"');
      expect(fresh.report).toContain('[REDACTED:anthropic-key]');
      expect(fresh.report).not.toContain(secret);
      expect(fresh.tokenExpiresAt!.getTime()).toBeLessThan(Date.now());
      expect(await resolveRunToken(issued.token)).toBeNull();
      expect((await call(`runs/${run.id}/report`, issued.token, { method: 'POST', body: { status: 'done', summary: 'again' } })).status).toBe(401);
      const usage = await prisma().usageRecord.findFirst({ where: { runId: run.id } });
      expect(usage?.costUsd).toBe(0.5);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('starts isolated tasks with restricted networking, stops them on the kill switch and enforces budgets', async () => {
    const { ensureDb, prisma, setSetting } = await import('@/server/db');
    await ensureDb();
    const { runnerConfig, startEcsRunTask, stopEcsRunTask, setEcsClientForTests } = await import('@/server/runs/ecs');
    const { issueRunToken, resolveRunToken } = await import('@/server/runs/tokens');
    const { stopActiveServerRuns, runServerCliRun } = await import('@/server/runs/runner');
    const { tick } = await import('@/modules/org/server/engine');
    vi.stubEnv('DEVCONTINUITY_RUNNER_CLUSTER', 'dc-cluster');
    vi.stubEnv('DEVCONTINUITY_RUNNER_TASK_DEFINITION', 'dc-runner:1');
    vi.stubEnv('DEVCONTINUITY_RUNNER_SUBNETS', 'subnet-a,subnet-b');
    vi.stubEnv('DEVCONTINUITY_RUNNER_SECURITY_GROUPS', 'sg-runner');
    vi.stubEnv('DEVCONTINUITY_RUNNER_REPO_URL', 'https://git.example.com/company/app.git');
    vi.stubEnv('DEVCONTINUITY_PUBLIC_URL', 'https://ai.example.com');
    expect(runnerConfig()).toMatchObject({ cluster: 'dc-cluster', taskDefinition: 'dc-runner:1', subnets: ['subnet-a', 'subnet-b'], securityGroups: ['sg-runner'], repoUrl: 'https://git.example.com/company/app.git' });
    const calls: { input?: Record<string, unknown>; kind: string }[] = [];
    const mock = {
      send: async (cmd: { input?: Record<string, unknown>; constructor: { name: string } }) => {
        const kind = cmd.input && 'task' in cmd.input && !('taskDefinition' in cmd.input) ? 'StopTask' : 'RunTask';
        calls.push({ kind, input: cmd.input });
        if (kind === 'RunTask') return { tasks: [{ taskArn: 'arn:aws:ecs:eu-west-1:123:task/dc-cluster/abc' }] };
        return {};
      },
    };
    setEcsClientForTests(mock);
    try {
      const started = await startEcsRunTask({ runId: 'run-1', token: 'dcrun_secret-token-value-1234567890', executor: 'claude-code' });
      expect(started.taskArn).toContain('task/dc-cluster');
      const startCall = calls.find((c) => c.kind === 'RunTask')!.input!;
      expect(startCall).toMatchObject({ cluster: 'dc-cluster', taskDefinition: 'dc-runner:1', launchType: 'FARGATE' });
      const net = startCall.networkConfiguration as { awsvpcConfiguration: { subnets: string[]; securityGroups: string[]; assignPublicIp: string } };
      expect(net.awsvpcConfiguration).toEqual({ subnets: ['subnet-a', 'subnet-b'], securityGroups: ['sg-runner'], assignPublicIp: 'DISABLED' });
      const overrides = startCall.overrides as { containerOverrides: { name: string; environment: { name: string; value: string }[] }[] };
      expect(overrides.containerOverrides[0].name).toBe('runner');
      expect(overrides.containerOverrides[0].environment.find((e) => e.name === 'DC_RUN_ID')?.value).toBe('run-1');
      expect(overrides.containerOverrides[0].environment.find((e) => e.name === 'DC_SERVER_URL')?.value).toBe('https://ai.example.com');
      expect(JSON.stringify(overrides)).not.toContain('ANTHROPIC_API_KEY');

      const dept = await prisma().department.create({ data: { key: uniq('killdept'), name: 'Kill', nameAr: 'إيقاف' } });
      const work = await prisma().workItem.create({ data: { title: 'Remote task', departmentId: dept.id, status: 'running' } });
      const run = await prisma().run.create({ data: { workItemId: work.id, purpose: 'work', executor: 'claude-code', taskArn: 'arn:aws:ecs:eu-west-1:123:task/dc-cluster/killme' } });
      const issued = await issueRunToken(run.id);
      expect(await resolveRunToken(issued.token)).not.toBeNull();
      await stopActiveServerRuns('Kill switch');
      expect(calls.some((c) => c.kind === 'StopTask' && c.input?.task === run.taskArn)).toBe(true);
      const stopped = await prisma().run.findUniqueOrThrow({ where: { id: run.id } });
      expect(stopped.status).toBe('cancelled');
      expect(await resolveRunToken(issued.token)).toBeNull();
      expect((await prisma().workItem.findUniqueOrThrow({ where: { id: work.id } })).status).toBe('queued');

      // The engine tick notices the kill switch and stops isolated tasks too.
      await setSetting('features', { aiOrg: true });
      await setSetting('killSwitch', true);
      const work2 = await prisma().workItem.create({ data: { title: 'Remote task 2', departmentId: dept.id, status: 'running' } });
      const run3 = await prisma().run.create({ data: { workItemId: work2.id, purpose: 'work', executor: 'codex', taskArn: 'arn:aws:ecs:eu-west-1:123:task/dc-cluster/kill2' } });
      const issued3 = await issueRunToken(run3.id);
      const logs: string[] = [];
      await tick((m) => logs.push(m));
      expect(calls.some((c) => c.kind === 'StopTask' && c.input?.task === run3.taskArn)).toBe(true);
      expect((await prisma().run.findUniqueOrThrow({ where: { id: run3.id } })).status).toBe('cancelled');
      expect(await resolveRunToken(issued3.token)).toBeNull();
      expect(logs.some((l) => l.includes('kill switch'))).toBe(true);
      await setSetting('killSwitch', false);

      // Department budgets block a run before any ECS task is started.
      const budgetDept = await prisma().department.create({ data: { key: uniq('budgetdept'), name: 'Budget', nameAr: 'ميزانية', budgetUsd: 1 } });
      await prisma().usageRecord.create({ data: { providerKind: 'cli', model: 'claude-code', job: 'worker', departmentId: budgetDept.id, costUsd: 2 } });
      const role = await prisma().role.create({ data: { key: uniq('budgetrole'), departmentId: budgetDept.id, title: 'Dev', titleAr: 'مطور', level: 'worker', instructions: 'x', executor: 'claude-code' } });
      const workItem = await prisma().workItem.create({ data: { title: 'Too expensive', departmentId: budgetDept.id, roleKey: role.key, status: 'running' } });
      const budgetRun = await prisma().run.create({ data: { workItemId: workItem.id, roleId: role.id, purpose: 'work', executor: 'claude-code' } });
      const before = calls.length;
      await expect(runServerCliRun({ runId: budgetRun.id, executor: 'claude-code', departmentId: budgetDept.id, log: () => {} })).rejects.toThrow(/budget/);
      expect(calls.length).toBe(before);
      await stopEcsRunTask('arn:aws:ecs:eu-west-1:123:task/dc-cluster/x', 'test');
    } finally {
      setEcsClientForTests(null);
      vi.unstubAllEnvs();
    }
  });
});
