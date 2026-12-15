import fs from 'node:fs';
import { visibleSessionUserIds } from '../auth/visibility';
import path from 'node:path';
import type { NextRequest } from 'next/server';
import { detectAgents, LAUNCH_AGENTS, LaunchAgent } from '../agents/binaries';
import { launchAgent } from '../agents/launcher';
import { DEFAULT_BASE_URL, JOBS, LOCAL_KINDS, PROVIDER_KINDS, ProviderKind, getBudget, getRoutes, listProviderModels, listProviders, testProvider, validateBaseUrl } from '../ai/gateway';
import { ask } from '../ask';
import { audit } from '../audit';
import { decryptBackupFile, runCloudBackup } from '../backup/cloud';
import { dataPath } from '../config';
import { costOverview } from '../costs';
import { getSetting, parseJson, prisma, setSetting } from '../db';
import { buildDigest } from '../digest';
import { analyzeWorktrees } from '../git/worktrees';
import { githubStatus, projectGithub } from '../github';
import { startJob } from '../jobs/manager';
import { nextRun, runScheduleAction, Timing } from '../scheduler';
import { CONTINUE_TARGETS, dismissLimitHandoff, getFallbackAgent, pendingLimitHandoffs, setFallbackAgent } from '../handoff/limit';
import { mcpServer } from '../live/connect';
import { copySkill, importExistingRules, mcpInventory, mcpSnippets, previewRules, skillInventory, syncRules, TARGETS } from '../rules';
import { PathError, isInside, validateLocalPath } from '../security/paths';
import { deleteSecret, listSecretNames, setSecret } from '../security/vault';
import { applyTriage, Triage, triageProject } from '../verify/triage';
import { cancelVerification, detectCommands, startVerification, validateCommand } from '../verify/runner';
import type { Route } from './routes';
import { pageOf, pageQuery } from '../pagination';

const json = (data: unknown, status = 200) => Response.json(data, { status });
async function body(req: NextRequest): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
const q = (req: NextRequest, k: string) => req.nextUrl.searchParams.get(k) ?? undefined;
const str = (v: unknown, max = 5000) => (typeof v === 'string' ? v.slice(0, max) : undefined);
function need(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new PathError(msg);
}

/** How to register DevContinuity's own MCP server, for this installation (checkout or npm). */
function devcontinuityMcpSnippets() {
  const m = mcpServer();
  return mcpSnippets('devcontinuity', m.command, m.args);
}

/** Server mode: Ask threads are visible like the sessions they quote (own, managed people, or all). */
async function askThreadWhere(): Promise<{ userId?: { in: string[] } }> {
  const ids = await visibleSessionUserIds();
  return ids === null ? {} : { userId: { in: ids } };
}

export const v2Routes: Route[] = [
  ['GET', 'notifications', async (req) => {
    const rows = await prisma().notification.findMany({ where: q(req, 'unread') === '1' ? { read: false } : {}, orderBy: { at: 'desc' }, take: 50 });
    // The badge counts what needs attention (warnings and errors), not routine information.
    const nextCursor = rows.length === 50 ? String(rows[rows.length - 1].id) : null;
    return json({ unread: await prisma().notification.count({ where: { read: false, level: { in: ['error', 'warning'] } } }), rows, nextCursor });
  }, { action: 'read' }],
  ['POST', 'notifications/read', async (req) => {
    const b = await body(req);
    await prisma().notification.updateMany({ where: Array.isArray(b.ids) ? { id: { in: b.ids.map(Number) } } : {}, data: { read: true } });
    return json({ ok: true });
  }, { action: 'write' }],
  ['GET', 'audit', async (req) => {
    const qp = pageQuery(req.nextUrl, 200, 1000);
    const cursorNum = qp.cursor && /^\d+$/.test(qp.cursor) ? Number(qp.cursor) : null;
    const rows = await prisma().auditEvent.findMany({ orderBy: [{ at: 'desc' }, { id: 'desc' }], take: qp.take, ...(cursorNum !== null ? { cursor: { id: cursorNum }, skip: 1 } : {}) });
    const page = pageOf(rows.map((r) => ({ ...r, id: String(r.id) })), qp.limit);
    return json(page.rows);
  }, { action: 'audit' }],
  ['GET', 'reports', async (req) => json(await prisma().report.findMany({ where: { kind: q(req, 'kind') }, orderBy: { createdAt: 'desc' }, take: 30 })), { action: 'read' }],
  ['POST', 'digest/:kind', async (_r, [kind]) => json(await buildDigest(kind === 'weekly' ? 'owner_weekly' : 'owner_daily')), { action: 'analyze' }],

  // ---------- AI providers, routes, budget ----------
  ['GET', 'providers', async () => json({ providers: await listProviders(), kinds: PROVIDER_KINDS, defaults: DEFAULT_BASE_URL, routes: await getRoutes(), jobs: JOBS, budget: await getBudget(), prices: await getSetting('modelPrices', {}), secrets: await listSecretNames(), privateProjectIds: await getSetting('privateProjectIds', []) }), { action: 'config' }],
  ['POST', 'providers', async (req) => {
    const b = await body(req);
    const kind = String(b.kind) as ProviderKind;
    need(PROVIDER_KINDS.includes(kind), 'Invalid provider kind.');
    const baseUrl = str(b.baseUrl) ? validateBaseUrl(String(b.baseUrl)) : kind === 'openai-compatible' ? null : null;
    need(kind !== 'openai-compatible' || baseUrl, 'A base URL is required for a custom provider.');
    const name = str(b.name, 80) || kind;
    const p = await prisma().provider.create({ data: { kind, name, baseUrl, models: Array.isArray(b.models) ? JSON.stringify(b.models.map(String)) : null } });
    if (str(b.apiKey) && !LOCAL_KINDS.includes(kind)) {
      await setSecret(`provider:${p.id}`, String(b.apiKey).trim());
      await prisma().provider.update({ where: { id: p.id }, data: { keyRef: `secret:provider:${p.id}` } });
    } else if (str(b.keyEnv)) await prisma().provider.update({ where: { id: p.id }, data: { keyRef: `env:${String(b.keyEnv).replace(/[^\w]/g, '')}` } });
    await audit('owner', 'provider.create', p.id, { kind, name });
    return json(p, 201);
  }, { action: 'config' }],
  ['PATCH', 'providers/:id', async (req, [id]) => {
    const b = await body(req);
    const data: Record<string, unknown> = {};
    if (typeof b.name === 'string') data.name = str(b.name, 80);
    if (typeof b.enabled === 'boolean') data.enabled = b.enabled;
    if (typeof b.baseUrl === 'string') data.baseUrl = b.baseUrl ? validateBaseUrl(b.baseUrl) : null;
    if (Array.isArray(b.models)) data.models = JSON.stringify(b.models.map(String));
    if (typeof b.priority === 'number') data.priority = b.priority;
    if (str(b.apiKey)) {
      await setSecret(`provider:${id}`, String(b.apiKey).trim());
      data.keyRef = `secret:provider:${id}`;
    }
    await audit('owner', 'provider.update', id, { ...data, apiKey: b.apiKey ? '(changed)' : undefined });
    return json(await prisma().provider.update({ where: { id }, data }));
  }, { action: 'config' }],
  ['DELETE', 'providers/:id', async (_r, [id]) => {
    await prisma().provider.delete({ where: { id } });
    await deleteSecret(`provider:${id}`);
    await audit('owner', 'provider.delete', id);
    return json({ ok: true });
  }, { action: 'config' }],
  ['GET', 'providers/:id/models', async (_r, [id]) => json(await listProviderModels(id)), { action: 'config' }],
  ['POST', 'providers/:id/test', async (req, [id]) => json(await testProvider(id, String((await body(req)).model ?? ''))), { action: 'config' }],
  ['PUT', 'ai/routes', async (req) => {
    const b = await body(req);
    const clean: Record<string, { providerId: string; model: string }[]> = {};
    for (const j of JOBS) {
      const list = (b as Record<string, unknown>)[j];
      if (Array.isArray(list)) clean[j] = list.filter((e) => e && typeof e === 'object' && (e as { providerId?: string }).providerId && (e as { model?: string }).model).map((e) => ({ providerId: String((e as { providerId: string }).providerId), model: String((e as { model: string }).model).slice(0, 120) })).slice(0, 5);
    }
    await setSetting('aiRoutes', clean);
    await audit('owner', 'ai.routes', null, clean);
    return json({ ok: true });
  }, { action: 'config' }],
  ['PUT', 'ai/prices', async (req) => {
    const b = await body(req);
    const clean: Record<string, { input: number; output: number }> = {};
    for (const [k, v] of Object.entries(b)) if (v && typeof v === 'object' && Number.isFinite(Number((v as { input: number }).input)) && Number.isFinite(Number((v as { output: number }).output))) clean[k.slice(0, 120)] = { input: Number((v as { input: number }).input), output: Number((v as { output: number }).output) };
    await setSetting('modelPrices', clean);
    return json({ ok: true });
  }, { action: 'config' }],
  ['PUT', 'budget', async (req) => {
    const b = await body(req);
    const cap = Number(b.monthlyCapUsd);
    const warn = Number(b.warnAtUsd);
    need(Number.isFinite(cap) && cap >= 0 && Number.isFinite(warn) && warn >= 0, 'Invalid budget.');
    await setSetting('budget', { monthlyCapUsd: cap, warnAtUsd: warn });
    await audit('owner', 'budget.update', null, { cap, warn });
    return json({ ok: true });
  }, { action: 'config' }],
  ['PUT', 'settings/advanced', async (req) => {
    const b = await body(req);
    const nums: [string, number, number][] = [['orgMaxConcurrent', 1, 6], ['taskCostCapUsd', 0.05, 50], ['agentMaxSteps', 5, 150], ['maxRework', 0, 5], ['officeTwoDThreshold', 1, 200]];
    for (const [k, min, max] of nums) if (typeof b[k] === 'number') await setSetting(k, Math.min(max, Math.max(min, Number(b[k]))));
    for (const k of ['digestUseAi', 'remoteApprovals']) if (typeof b[k] === 'boolean') await setSetting(k, b[k]);
    if (Array.isArray(b.privateProjectIds)) await setSetting('privateProjectIds', b.privateProjectIds.map(String));
    await audit('owner', 'settings.advanced', null, b);
    return json({ ok: true });
  }, { action: 'config' }],
  ['GET', 'settings/advanced', async () => json({ orgMaxConcurrent: await getSetting('orgMaxConcurrent', 2), taskCostCapUsd: await getSetting('taskCostCapUsd', 2), agentMaxSteps: await getSetting('agentMaxSteps', 40), maxRework: await getSetting('maxRework', 2), officeTwoDThreshold: await getSetting('officeTwoDThreshold', 30), digestUseAi: await getSetting('digestUseAi', false), remoteApprovals: await getSetting('remoteApprovals', false), privateProjectIds: await getSetting('privateProjectIds', []) }), { action: 'config' }],
  ['PUT', 'secrets/:name', async (req, [name]) => {
    need(['backupPassphrase', 'r2SecretAccessKey'].includes(name), 'Unknown secret.');
    const v = str((await body(req)).value, 500);
    need(v && v.length >= (name === 'backupPassphrase' ? 12 : 8), name === 'backupPassphrase' ? 'Use a passphrase of at least 12 characters.' : 'Value too short.');
    await setSecret(name, v);
    await audit('owner', 'secret.set', name);
    return json({ ok: true });
  }, { action: 'config' }],

  // ---------- Agents: detection, launch, Claude readiness ----------
  ['GET', 'agents/detect', async () => json({ agents: await detectAgents(), paths: await getSetting('agentPaths', {}) }), { action: 'read' }],
  ['PUT', 'agents/paths', async (req) => {
    const b = await body(req);
    const clean: Record<string, string> = {};
    for (const a of LAUNCH_AGENTS) if (typeof b[a] === 'string' && (b[a] as string).trim()) clean[a] = validateLocalPath(b[a]);
    await setSetting('agentPaths', clean);
    return json({ ok: true });
  }, { action: 'config' }],
  ['POST', 'launch', async (req) => {
    const b = await body(req);
    need(LAUNCH_AGENTS.includes(String(b.agent) as LaunchAgent), 'Unknown agent.');
    return json(await launchAgent({ agent: String(b.agent) as LaunchAgent, projectId: str(b.projectId), sessionId: str(b.sessionId), dir: str(b.dir) ? validateLocalPath(b.dir) : undefined, resume: b.resume === true, promptText: str(b.promptText, 200_000) }));
  }, { action: 'config' }],
  // ---------- Automatic handoff when an agent hits a limit ----------
  ['GET', 'handoff/limits', async () => json({ items: await pendingLimitHandoffs(), fallback: await getFallbackAgent(), targets: CONTINUE_TARGETS }), { action: 'read' }],
  ['POST', 'handoff/limits/:id/dismiss', async (_r, [id]) => {
    await dismissLimitHandoff(id);
    return json({ ok: true });
  }, { action: 'write' }],
  ['GET', 'settings/fallback-agent', async () => json({ fallback: await getFallbackAgent(), targets: CONTINUE_TARGETS }), { action: 'read' }],
  ['PUT', 'settings/fallback-agent', async (req) => {
    await setFallbackAgent(String((await body(req)).agent ?? ''));
    return json({ fallback: await getFallbackAgent() });
  }, { action: 'config' }],
  ['GET', 'claude/status', async () => {
    const agents = await detectAgents();
    const claude = agents.find((a) => a.agent === 'claude-code')!;
    const home = process.env.USERPROFILE ?? '';
    const signedIn = fs.existsSync(path.join(home, '.claude', '.credentials.json'));
    const lastLimit = await prisma().session.findFirst({ where: { agent: 'claude-code', endState: 'api_error' }, orderBy: { endedAt: 'desc' }, select: { endedAt: true, endStateDetail: true } });
    const lastOk = await prisma().session.findFirst({ where: { agent: 'claude-code', endState: 'completed_turn' }, orderBy: { endedAt: 'desc' }, select: { endedAt: true } });
    const workersOnClaude = await prisma().role.count({ where: { executor: 'claude-code' } });
    const resumable = await prisma().session.count({ where: { agent: 'claude-code', isSubagent: false, endState: { in: ['interrupted_tool', 'interrupted_response', 'awaiting_assistant', 'api_error'] } } });
    return json({ cli: claude, credentialsFilePresent: signedIn, lastLimit, lastOk, workersOnClaude, resumable, mcp: devcontinuityMcpSnippets() });
  }, { action: 'read' }],

  // ---------- Ask my projects ----------
  ['POST', 'ask', async (req) => {
    const b = await body(req);
    need(str(b.question) && String(b.question).trim().length > 2, 'Ask a question.');
    return json(await ask(String(b.question).trim(), { threadId: str(b.threadId), projectId: str(b.projectId) }));
  }, { action: 'analyze' }],
  ['GET', 'ask/threads', async () => json(await prisma().chatThread.findMany({ where: await askThreadWhere(), orderBy: { updatedAt: 'desc' }, take: 50 })), { action: 'read' }],
  ['GET', 'ask/threads/:id', async (_r, [id]) => json(await prisma().chatThread.findFirst({ where: { id, ...(await askThreadWhere()) }, include: { messages: { orderBy: { createdAt: 'asc' } } } })), { action: 'read' }],

  // ---------- Verification & triage ----------
  ['GET', 'projects/:id/verify', async (_r, [id]) => {
    const p = await prisma().project.findUnique({ where: { id } });
    need(p, 'Project not found.');
    const runs = await prisma().verificationRun.findMany({ where: { projectId: id }, orderBy: { startedAt: 'desc' }, take: 20 });
    const triage = await prisma().task.groupBy({ by: ['triage'], where: { projectId: id, status: 'requires_verification' }, _count: true });
    return json({ testCommand: p.testCommand, detected: p.pathVerified && fs.existsSync(p.rootPath) ? detectCommands(p.rootPath) : [], runs, triage });
  }, { action: 'read' }],
  ['PUT', 'projects/:id/test-command', async (req, [id]) => {
    const c = str((await body(req)).command, 300);
    await prisma().project.update({ where: { id }, data: { testCommand: c ? validateCommand(c) : null } });
    return json({ ok: true });
  }, { action: 'write' }],
  ['POST', 'projects/:id/verify', async (req, [id]) => json({ runId: await startVerification(id, String((await body(req)).command ?? '')) }, 202), { action: 'write' }],
  ['GET', 'verify/:id', async (_r, [id]) => json(await prisma().verificationRun.findUnique({ where: { id } })), { action: 'read' }],
  ['POST', 'verify/:id/cancel', async (_r, [id]) => json({ cancelled: cancelVerification(id) }), { action: 'write' }],
  ['POST', 'tasks/bulk-verify', async (req) => {
    const b = await body(req);
    const ids = Array.isArray(b.taskIds) ? b.taskIds.map(String) : [];
    const run = str(b.runId) ? await prisma().verificationRun.findUnique({ where: { id: String(b.runId) } }) : null;
    need(ids.length && run && run.status === 'passed', 'Select tasks and a passed verification run.');
    for (const t of await prisma().task.findMany({ where: { id: { in: ids } } })) {
      const ev = parseJson<unknown[]>(t.evidence, []);
      ev.push({ type: 'manual_note', detail: `Owner verified with passing run: ${run.command} (${run.finishedAt?.toISOString()})`, at: new Date().toISOString() });
      await prisma().task.update({ where: { id: t.id }, data: { status: 'completed', verification: 'verified', manualOverride: true, evidence: JSON.stringify(ev) } });
    }
    await audit('owner', 'tasks.bulk-verify', run.id, { count: ids.length });
    return json({ updated: ids.length });
  }, { action: 'write' }],
  ['POST', 'projects/:id/triage', async (_r, [id]) => json({ jobId: await startJob('triage', async (h) => {
    h.progress(0, 1, 'Checking recorded changes against the files and Git…');
    const r = await triageProject(id);
    h.progress(1, 1, 'Triage finished.');
    return r;
  }) }, 202), { action: 'analyze' }],
  ['POST', 'triage/all', async () => json({ jobId: await startJob('triage', async (h) => {
    const projects = await prisma().project.findMany({ where: { tasks: { some: { status: 'requires_verification' } } }, select: { id: true, name: true } });
    const total: Record<string, number> = {};
    for (let i = 0; i < projects.length; i++) {
      h.progress(i, projects.length, `Triage: ${projects[i].name}`);
      for (const [k, v] of Object.entries(await triageProject(projects[i].id))) total[k] = (total[k] ?? 0) + v;
    }
    h.progress(projects.length, projects.length, 'Triage finished.');
    return total;
  }, { exclusive: true }) }, 202), { action: 'analyze' }],
  ['POST', 'triage/apply', async (req) => {
    const b = await body(req);
    need(['likely_done', 'likely_not_done', 'no_code_changes', 'unknown'].includes(String(b.triage)) && ['completed', 'pending', 'cancelled'].includes(String(b.action)), 'Invalid triage action.');
    return json({ updated: await applyTriage({ projectId: str(b.projectId), triage: b.triage as Triage, action: b.action as 'completed' | 'pending' | 'cancelled', taskIds: Array.isArray(b.taskIds) ? b.taskIds.map(String) : undefined }) });
  }, { action: 'write' }],

  // ---------- Worktrees ----------
  ['GET', 'projects/:id/worktrees', async (_r, [id]) => json(await analyzeWorktrees(id)), { action: 'read' }],

  // ---------- Rules, MCP, skills ----------
  ['GET', 'projects/:id/rules', async (_r, [id]) => {
    const p = await prisma().project.findUnique({ where: { id } });
    need(p, 'Project not found.');
    return json({ rules: p.rules ?? '', targets: TARGETS, preview: p.pathVerified && fs.existsSync(p.rootPath) ? await previewRules(id) : [] });
  }, { action: 'read' }],
  ['PUT', 'projects/:id/rules', async (req, [id]) => {
    await prisma().project.update({ where: { id }, data: { rules: str((await body(req)).rules, 50_000) ?? '' } });
    return json({ ok: true });
  }, { action: 'write' }],
  ['POST', 'projects/:id/rules/import', async (_r, [id]) => json({ rules: await importExistingRules(id) }), { action: 'write' }],
  ['POST', 'projects/:id/rules/sync', async (req, [id]) => {
    const b = await body(req);
    const t = b.targets;
    return json(await syncRules(id, Array.isArray(t) ? t.map(String) : [], { sharedMemory: b.sharedMemory === true }));
  }, { action: 'write' }],
  ['GET', 'mcp', async () => json({ ...(await mcpInventory()), skills: skillInventory(), devcontinuity: devcontinuityMcpSnippets() }), { action: 'read' }],
  ['POST', 'skills/copy', async (req) => {
    const b = await body(req);
    return json({ copiedTo: await copySkill(String(b.from), String(b.skill), String(b.to)) });
  }, { action: 'write' }],

  // ---------- Costs & GitHub ----------
  ['GET', 'costs', async () => json(await costOverview()), { action: 'costs' }],
  ['GET', 'github/status', async () => json(await githubStatus()), { action: 'read' }],
  ['GET', 'projects/:id/github', async (_r, [id]) => json(await projectGithub(id)), { action: 'read' }],

  // ---------- Schedules ----------
  ['GET', 'schedules', async () => json(await prisma().schedule.findMany({ orderBy: { createdAt: 'asc' } })), { action: 'read' }],
  ['POST', 'schedules', async (req) => {
    const b = await body(req);
    const actions = ['digest_daily', 'digest_weekly', 'archive_assets', 'worktree_scan', 'verify_project', 'security_scan', 'order'];
    need(str(b.name) && actions.includes(String(b.action)), 'Name and a valid action are required.');
    const timing = (b.timing ?? { every: 'day', at: '08:00' }) as Timing;
    need(['day', 'week', 'hours'].includes(timing.every), 'Invalid timing.');
    const payload = (b.payload ?? {}) as Record<string, unknown>;
    if (payload.command) validateCommand(String(payload.command));
    const s = await prisma().schedule.create({ data: { name: String(b.name), action: String(b.action), timing: JSON.stringify(timing), payload: JSON.stringify(payload), nextRunAt: nextRun(timing) } });
    await audit('owner', 'schedule.create', s.id, b);
    return json(s, 201);
  }, { action: 'config' }],
  ['PATCH', 'schedules/:id', async (req, [id]) => {
    const b = await body(req);
    const data: Record<string, unknown> = {};
    if (typeof b.enabled === 'boolean') data.enabled = b.enabled;
    if (b.timing) {
      data.timing = JSON.stringify(b.timing);
      data.nextRunAt = nextRun(b.timing as Timing);
    }
    if (typeof b.name === 'string') data.name = str(b.name, 120);
    return json(await prisma().schedule.update({ where: { id }, data }));
  }, { action: 'config' }],
  ['DELETE', 'schedules/:id', async (_r, [id]) => {
    await prisma().schedule.delete({ where: { id } });
    await audit('owner', 'schedule.delete', id);
    return json({ ok: true });
  }, { action: 'config' }],
  ['POST', 'schedules/:id/run', async (_r, [id]) => {
    const s = await prisma().schedule.findUnique({ where: { id } });
    need(s, 'Schedule not found.');
    const result = await runScheduleAction(s.action, parseJson(s.payload, {}));
    await prisma().schedule.update({ where: { id }, data: { lastRunAt: new Date(), lastResult: `ok (manual): ${result}`.slice(0, 500) } });
    return json({ result });
  }, { action: 'config' }],

  // ---------- Prompt library ----------
  ['GET', 'prompts', async () => json(await prisma().promptTemplate.findMany({ orderBy: [{ uses: 'desc' }, { title: 'asc' }] })), { action: 'read' }],
  ['POST', 'prompts', async (req) => {
    const b = await body(req);
    need(str(b.title) && str(b.body), 'Title and body are required.');
    return json(await prisma().promptTemplate.create({ data: { title: String(b.title).slice(0, 160), body: String(b.body).slice(0, 30_000), category: str(b.category, 40) ?? 'general', tags: str(b.tags, 300) ?? null, lang: b.lang === 'ar' ? 'ar' : 'en' } }), 201);
  }, { action: 'write' }],
  ['PATCH', 'prompts/:id', async (req, [id]) => {
    const b = await body(req);
    const data: Record<string, unknown> = {};
    for (const k of ['title', 'body', 'category', 'tags']) if (typeof b[k] === 'string') data[k] = str(b[k], 30_000);
    return json(await prisma().promptTemplate.update({ where: { id }, data }));
  }, { action: 'write' }],
  ['DELETE', 'prompts/:id', async (_r, [id]) => {
    await prisma().promptTemplate.delete({ where: { id } });
    return json({ ok: true });
  }, { action: 'write' }],
  ['POST', 'prompts/:id/use', async (req, [id]) => {
    const b = await body(req);
    const t = await prisma().promptTemplate.findUnique({ where: { id } });
    need(t, 'Template not found.');
    const project = str(b.projectId) ? await prisma().project.findUnique({ where: { id: String(b.projectId) } }) : null;
    const vars: Record<string, string> = { project: project?.name ?? '', projectPath: project?.rootPath ?? '', ...(typeof b.vars === 'object' && b.vars ? (b.vars as Record<string, string>) : {}) };
    const text = t.body.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => vars[k] ?? `{{${k}}}`);
    await prisma().promptTemplate.update({ where: { id }, data: { uses: { increment: 1 } } });
    return json({ text });
  }, { action: 'write' }],

  // ---------- Cloud backup ----------
  ['GET', 'backup/cloud', async () => {
    const secrets = await listSecretNames();
    const dir = dataPath('backups');
    const encrypted = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.dcenc')).map((f) => ({ name: f, sizeMb: fs.statSync(path.join(dir, f)).size / 1048576 })) : [];
    return json({ settings: await getSetting('cloudBackup', {}), hasPassphrase: secrets.includes('backupPassphrase'), hasR2Secret: secrets.includes('r2SecretAccessKey'), encrypted });
  }, { action: 'config' }],
  ['PUT', 'backup/cloud', async (req) => {
    const b = await body(req);
    const folder = str(b.folder) ? validateLocalPath(b.folder) : undefined;
    const r2 = b.r2 && typeof b.r2 === 'object' ? (b.r2 as Record<string, string>) : undefined;
    if (r2) need(/^[a-f0-9]{32}$/i.test(r2.accountId ?? '') && /^[a-z0-9][a-z0-9-]{1,62}$/.test(r2.bucket ?? '') && (r2.accessKeyId ?? '').length >= 16, 'Invalid R2 account id, bucket or access key id.');
    await setSetting('cloudBackup', { folder, r2: r2 ? { accountId: r2.accountId, bucket: r2.bucket, accessKeyId: r2.accessKeyId, prefix: r2.prefix || 'devcontinuity' } : undefined });
    return json({ ok: true });
  }, { action: 'config' }],
  ['POST', 'backup/cloud/run', async () => json({ jobId: await startJob('cloud-backup', async (h) => {
    h.progress(0, 1, 'Creating, encrypting and uploading the backup…');
    const r = await runCloudBackup();
    h.progress(1, 1, r.results.join('; '));
    return r;
  }, { exclusive: true }) }, 202), { action: 'config' }],
  ['POST', 'backup/decrypt', async (req) => {
    const b = await body(req);
    const file = path.join(dataPath('backups'), path.basename(String(b.name ?? '')));
    need(file.endsWith('.dcenc') && fs.existsSync(file) && isInside(file, dataPath('backups')), 'Encrypted backup not found.');
    const out = await decryptBackupFile(file, String(b.passphrase ?? ''));
    const row = await prisma().backup.create({ data: { filePath: out, sizeMb: fs.statSync(out).size / 1048576, kind: 'decrypted', note: `decrypted from ${path.basename(file)}` } });
    return json({ backupId: row.id, file: out });
  }, { action: 'config' }],

  // ---------- Remote access & voice ----------
  ['GET', 'remote/status', async () => json({ allowRemote: process.env.DEVCONTINUITY_ALLOW_REMOTE === '1', hosts: (process.env.DEVCONTINUITY_REMOTE_HOSTS ?? '').split(',').filter(Boolean), accessTeam: process.env.CF_ACCESS_TEAM_DOMAIN ?? null, accessAudConfigured: !!process.env.CF_ACCESS_AUD, remoteApprovals: await getSetting('remoteApprovals', false), cloudflaredInstalled: (process.env.PATH ?? '').split(path.delimiter).some((d) => d && fs.existsSync(path.join(d, 'cloudflared.exe'))) }), { action: 'config' }],
  ['POST', 'voice/intent', async (req) => {
    const text = String((await body(req)).text ?? '').trim();
    const projects = await prisma().project.findMany({ select: { id: true, name: true } });
    const agentWords: [RegExp, LaunchAgent][] = [[/claude|كلود/i, 'claude-code'], [/codex|كودكس/i, 'codex'], [/open ?code|أوبن ?كود/i, 'opencode'], [/cursor|كيرسر|كرسر/i, 'cursor']];
    const agent = agentWords.find(([re]) => re.test(text))?.[1];
    const project = projects.filter((p) => text.toLowerCase().includes(p.name.toLowerCase()) || text.toLowerCase().includes(p.name.toLowerCase().replace(/[-_]/g, ' '))).sort((a, b) => b.name.length - a.name.length)[0];
    if (/^(continue|resume|كمل|أكمل|تابع|استمر)/i.test(text) && project && agent) return json({ action: 'launch', agent, projectId: project.id, projectName: project.name });
    if (/^(ask|what|where|which|how|why|when|هل|ما|ماذا|أين|اين|كيف|لماذا|متى)/i.test(text)) return json({ action: 'ask', question: text });
    return json({ action: 'order', instruction: text, projectId: project?.id ?? null });
  }, { action: 'read' }],
];
