import type { NextRequest } from 'next/server';
import { audit } from '@/server/audit';
import { getSetting, parseJson, prisma, setSetting } from '@/server/db';
import { PathError } from '@/server/security/paths';
import { validateCommand } from '@/server/verify/runner';
import { abortAll, answerDecision, createCompare, createOrder } from './server/engine';
import { stopActiveServerRuns } from '@/server/runs/runner';
import { CLI_EXECUTORS, CUSTOM_PREFIX, EXECUTOR_PRESETS, cleanCustomExecutors, getCustomExecutors } from './server/executors';
import { seedOrg } from './server/seed';
import { officeRoutes } from './office-api';
import { applyCatalogRole, applyOrgTemplate, getOrgTemplates, getRoleCatalog } from './server/templates';
import { applyOrgConfig, exportOrgConfig, previewOrgConfig } from './server/config-file';
import { AUTONOMY_LEVELS, availableExecutors, effectiveAutonomy, executorAllowed, getCompanyPolicies, isAutonomyLevel, killedDepartmentIds, setCompanyPolicies } from './server/policies';
import { stopDepartmentWork } from './server/engine';
import type { Route } from '@/server/api/routes';
import { currentActor } from '@/server/auth/context';
import { can } from '@/server/auth/permissions';
import { departmentFromBody, departmentFromPathId, departmentFromRoleId, departmentFromWorkItem } from '@/server/auth/route-access';
import { serverMode } from '@/server/config';
import { pageOf, pageQuery } from '@/server/pagination';

/**
 * API of the optional AI organization module. The core API router only dispatches to these routes
 * while the module is switched on (Settings → Features); otherwise they answer 404.
 */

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
/** "api", a built-in CLI agent, or a custom agent that is still configured. */
async function validExecutor(e: unknown): Promise<boolean> {
  const v = String(e);
  if (v === 'api' || (CLI_EXECUTORS as readonly string[]).includes(v)) return true;
  return v.startsWith(CUSTOM_PREFIX) && (await getCustomExecutors()).some((c) => c.key === v.slice(CUSTOM_PREFIX.length));
}
const AUTONOMY = ['L0', 'L1', 'L2', 'L3'];

export const orgRoutes: Route[] = [
  // ---------- Organization ----------
  ['GET', 'org', async () => {
    const depts = await prisma().department.findMany({ orderBy: { sort: 'asc' }, include: { roles: { orderBy: { sort: 'asc' } } } });
    const busy = await prisma().workItem.groupBy({ by: ['roleKey', 'status'], where: { status: { notIn: ['done', 'rejected', 'cancelled', 'failed'] } }, _count: true });
    return json({ departments: depts, workload: busy });
  }, { action: 'read' }],
  ['POST', 'org/seed', async () => json(await seedOrg()), { action: 'org' }],
  ['POST', 'departments', async (req) => {
    const b = await body(req);
    need(str(b.key) && /^[a-z0-9_]{2,40}$/.test(String(b.key)) && str(b.name), 'key (a-z, 0-9, _) and name are required.');
    return json(await prisma().department.create({ data: { key: String(b.key), name: String(b.name), nameAr: str(b.nameAr) ?? String(b.name), description: str(b.description) ?? null, sort: 500 } }), 201);
  }, { action: 'org' }],
  ['PATCH', 'departments/:id', async (req, [id]) => {
    const b = await body(req);
    const data: Record<string, unknown> = {};
    for (const k of ['name', 'nameAr', 'description']) if (typeof b[k] === 'string') data[k] = str(b[k]);
    if (typeof b.enabled === 'boolean') data.enabled = b.enabled;
    if (b.budgetUsd === null || typeof b.budgetUsd === 'number') data.budgetUsd = b.budgetUsd;
    await audit('owner', 'department.update', id, data);
    return json(await prisma().department.update({ where: { id }, data }));
  }, { action: 'org.department', department: departmentFromPathId }],
  ['POST', 'roles', async (req) => {
    const b = await body(req);
    need(str(b.key) && /^[a-z0-9_]{2,40}$/.test(String(b.key)) && str(b.title) && str(b.departmentId), 'key, title and departmentId are required.');
    const kind = b.kind === 'human' ? 'human' : 'agent';
    const policy = await getCompanyPolicies();
    let userId: string | null = null;
    if (kind === 'human') {
      need(typeof b.userId === 'string' && b.userId.trim(), 'A human role needs a userId (the person filling the seat).');
      const u = await prisma().user.findFirst({ where: { id: String(b.userId).trim(), status: 'active' }, select: { id: true } });
      need(u, 'Unknown or disabled user for this human role.');
      userId = u.id;
    }
    const executor = kind === 'human' ? 'api' : (await validExecutor(b.executor)) ? String(b.executor) : 'api';
    if (kind === 'agent') need(await executorAllowed(executor, policy), `Company policy does not allow the executor "${executor}".`);
    need(b.autonomy === undefined || AUTONOMY.includes(String(b.autonomy)), 'Invalid autonomy level.');
    const requestedAutonomy = b.autonomy !== undefined ? String(b.autonomy) : 'L1';
    need(isAutonomyLevel(requestedAutonomy) && (AUTONOMY_LEVELS.indexOf(requestedAutonomy) <= AUTONOMY_LEVELS.indexOf(policy.autonomyLimit)), `Autonomy ${requestedAutonomy} exceeds the company limit ${policy.autonomyLimit}.`);
    const role = await prisma().role.create({ data: { key: String(b.key), departmentId: String(b.departmentId), title: String(b.title), titleAr: str(b.titleAr) ?? String(b.title), level: ['head', 'worker'].includes(String(b.level)) ? String(b.level) : 'worker', kind, userId, reportsToKey: str(b.reportsToKey) ?? null, executor, modelRoute: str(b.modelRoute, 200) ?? 'worker', instructions: str(b.instructions, 8000) ?? 'Do the assigned task carefully and report precisely.', autonomy: effectiveAutonomy(requestedAutonomy, policy.autonomyLimit), sort: 500 } });
    await audit('owner', 'role.create', role.key, { kind, executor });
    return json(role, 201);
  }, { action: 'org.role', department: departmentFromBody }],
  ['PATCH', 'roles/:id', async (req, [id]) => {
    const b = await body(req);
    const existing = await prisma().role.findUnique({ where: { id }, select: { id: true, kind: true, executor: true, autonomy: true } });
    need(existing, 'Role not found.');
    const policy = await getCompanyPolicies();
    const data: Record<string, unknown> = {};
    for (const k of ['title', 'titleAr', 'instructions', 'reportsToKey']) if (typeof b[k] === 'string') data[k] = str(b[k], 8000);
    if (typeof b.modelRoute === 'string') data.modelRoute = str(b.modelRoute, 200);
    if (typeof b.enabled === 'boolean') data.enabled = b.enabled;
    if (b.executor !== undefined) {
      need(await validExecutor(b.executor), 'Invalid executor.');
      data.executor = b.executor;
    }
    if (b.autonomy !== undefined) {
      need(AUTONOMY.includes(String(b.autonomy)), 'Invalid autonomy level.');
      const requested = String(b.autonomy);
      need(isAutonomyLevel(requested) && AUTONOMY_LEVELS.indexOf(requested) <= AUTONOMY_LEVELS.indexOf(policy.autonomyLimit), `Autonomy ${requested} exceeds the company limit ${policy.autonomyLimit}.`);
      data.autonomy = effectiveAutonomy(requested, policy.autonomyLimit);
    }
    if (Array.isArray(b.allowedCommands)) data.allowedCommands = JSON.stringify(b.allowedCommands.map((c) => validateCommand(String(c))));
    if (typeof b.departmentId === 'string') data.departmentId = b.departmentId;
    if (b.kind !== undefined) {
      need(b.kind === 'agent' || b.kind === 'human', 'kind must be agent or human.');
      data.kind = b.kind;
      if (b.kind === 'agent') data.userId = null;
    }
    if (b.userId !== undefined || data.kind === 'human') {
      const uid = typeof b.userId === 'string' ? b.userId.trim() : '';
      if (data.kind === 'human' || (b.kind === undefined && typeof b.userId === 'string' && uid)) {
        need(uid, 'A human role needs a userId (the person filling the seat).');
        const u = await prisma().user.findFirst({ where: { id: uid, status: 'active' }, select: { id: true } });
        need(u, 'Unknown or disabled user for this human role.');
        data.userId = u.id;
        if (b.kind === undefined) data.kind = 'human';
      } else if (b.userId === null) data.userId = null;
    }
    const finalKind = typeof data.kind === 'string' ? data.kind : existing.kind;
    const finalExecutor = typeof data.executor === 'string' ? data.executor : existing.executor;
    if (finalKind === 'agent') need(await executorAllowed(finalExecutor, policy), `Company policy does not allow the executor "${finalExecutor}".`);
    await audit('owner', 'role.update', id, data);
    return json(await prisma().role.update({ where: { id }, data }));
  }, { action: 'org.role', department: departmentFromRoleId }],
  ['POST', 'org/executors', async (req) => {
    const b = await body(req);
    need(await validExecutor(b.executor), 'Invalid executor.');
    need(await executorAllowed(String(b.executor)), `Company policy does not allow the executor "${String(b.executor)}".`);
    const where = b.scope === 'all' ? { level: 'worker', kind: 'agent' } : { level: 'worker', kind: 'agent', autonomy: { in: ['L2', 'L3'] } };
    const r = await prisma().role.updateMany({ where, data: { executor: String(b.executor) } });
    await audit('owner', 'org.executors', String(b.executor), { scope: b.scope, count: r.count });
    return json({ updated: r.count });
  }, { action: 'org' }],

  // ---------- Orders, work, decisions ----------
  ['GET', 'orders', async (req) => {
    const qp = pageQuery(req.nextUrl, 100, 200);
    const rows = await prisma().order.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: qp.take, ...(qp.cursorArg ? { cursor: qp.cursorArg, skip: 1 } : {}), include: { _count: { select: { workItems: true } } } });
    const page = pageOf(rows, qp.limit);
    return json(page.rows);
  }, { action: 'read' }],
  ['POST', 'orders', async (req) => {
    const b = await body(req);
    return json(await createOrder({ instruction: String(b.instruction ?? ''), projectId: str(b.projectId) || null, title: str(b.title), lang: str(b.lang) }), 201);
  }, { action: 'write' }],
  ['GET', 'orders/:id', async (_r, [id]) => {
    const db = prisma();
    const order = await db.order.findUnique({ where: { id } });
    if (!order) throw Object.assign(new Error('Order not found.'), { status: 404 });
    const items = await db.workItem.findMany({ where: { orderId: id }, orderBy: [{ createdAt: 'asc' }], select: { id: true, parentId: true, kind: true, type: true, title: true, status: true, roleKey: true, executor: true, branch: true, costUsd: true, attempts: true, evidence: true, updatedAt: true } });
    const decisions = await db.decisionRequest.findMany({ where: { orderId: id }, orderBy: { createdAt: 'desc' } });
    return json({ order: { ...order, plan: parseJson(order.plan, null) }, items: items.map((i) => ({ ...i, evidence: parseJson(i.evidence, {}) })), decisions });
  }, { action: 'read' }],
  ['POST', 'orders/:id/cancel', async (_r, [id]) => {
    await prisma().workItem.updateMany({ where: { orderId: id, status: { in: ['planned', 'queued', 'changes_requested', 'blocked'] } }, data: { status: 'cancelled' } });
    await prisma().order.update({ where: { id }, data: { status: 'cancelled' } });
    await prisma().decisionRequest.updateMany({ where: { orderId: id, status: 'pending' }, data: { status: 'expired' } });
    await audit('owner', 'order.cancel', id);
    return json({ ok: true });
  }, { action: 'write' }],
  ['GET', 'workitems/:id', async (_r, [id]) => {
    const db = prisma();
    const w = await db.workItem.findUnique({ where: { id }, include: { runs: { orderBy: { startedAt: 'asc' }, include: { role: { select: { title: true, key: true } } } } } });
    if (!w) throw Object.assign(new Error('Not found.'), { status: 404 });
    return json({ ...w, evidence: parseJson(w.evidence, {}), acceptance: parseJson(w.acceptance, []) });
  }, { action: 'read' }],
  ['POST', 'workitems/:id/retry', async (_r, [id]) => {
    await prisma().workItem.update({ where: { id }, data: { status: 'queued', attempts: 0 } });
    await audit('owner', 'workitem.retry', id);
    return json({ ok: true });
  }, { action: 'workitem', department: departmentFromWorkItem }],
  ['POST', 'compare', async (req) => {
    const b = await body(req);
    const ex = Array.isArray(b.executors) ? b.executors.map(String) : [];
    need(ex.length === 2 && (await Promise.all(ex.map(validExecutor))).every(Boolean), 'Choose two executors.');
    return json(await createCompare({ projectId: String(b.projectId), instruction: String(b.instruction ?? ''), executors: [ex[0], ex[1]], roleKey: str(b.roleKey) }), 201);
  }, { action: 'write' }],
  ['GET', 'decisions', async (req) => {
    const where: Record<string, unknown> = { status: q(req, 'status') ?? 'pending', kind: q(req, 'kind') ? { in: q(req, 'kind')!.split(',') } : undefined };
    if (serverMode()) {
      const actor = currentActor();
      if (!can(actor, 'people')) {
        // Only company admins see every decision; everyone else sees the decisions assigned to them.
        if (!actor || actor.kind !== 'user' || !actor.userId) return json([]);
        where.assigneeUserId = actor.userId;
      }
    }
    const qp = pageQuery(req.nextUrl, 100, 200);
    const rows = await prisma().decisionRequest.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: qp.take, ...(qp.cursorArg ? { cursor: qp.cursorArg, skip: 1 } : {}) });
    return json(pageOf(rows, qp.limit).rows);
  }, { action: 'read' }],
  ['POST', 'decisions/:id', async (req, [id]) => {
    const b = await body(req);
    return json(await answerDecision(id, String(b.answer ?? ''), str(b.comment, 4000), currentActor()));
  }, { action: 'decision.answer' }],

  // ---------- Agents (executors) ----------
  ['GET', 'executors', async () => json({ builtin: ['api', ...CLI_EXECUTORS], custom: await getCustomExecutors(), presets: EXECUTOR_PRESETS }), { action: 'read' }],
  ['PUT', 'executors', async (req) => {
    const b = await body(req);
    let agents;
    try {
      agents = cleanCustomExecutors(b.agents);
    } catch (e) {
      throw new PathError((e as Error).message);
    }
    await setSetting('customExecutors', agents);
    await audit('owner', 'org.executors', null, { keys: agents.map((a) => a.key) });
    return json({ custom: agents });
  }, { action: 'org' }],

  // ---------- Phase 6: easy configuration (catalog, templates, YAML, company policies) ----------
  ['GET', 'org/catalog', async () => json(await getRoleCatalog()), { action: 'read' }],
  ['POST', 'org/catalog/apply', async (req) => {
    const b = await body(req);
    const r = await applyCatalogRole(b);
    await audit('owner', 'org.catalog.apply', r.role.key, { catalogId: String(b.catalogId ?? ''), departmentId: r.role.departmentId });
    return json(r, 201);
  }, { action: 'org.role', department: departmentFromBody }],
  ['GET', 'org/templates', async () => json({ templates: await getOrgTemplates() }), { action: 'read' }],
  ['POST', 'org/templates/apply', async (req) => {
    const b = await body(req);
    const r = await applyOrgTemplate(b.templateId);
    await audit('owner', 'org.template.apply', r.template, { departmentsCreated: r.departmentsCreated, rolesCreated: r.rolesCreated, skipped: r.skipped });
    return json(r, 201);
  }, { action: 'org' }],
  ['GET', 'org/policy', async () => {
    const [policies, executors, depts] = await Promise.all([
      getCompanyPolicies(),
      availableExecutors(),
      prisma().department.findMany({ orderBy: [{ sort: 'asc' }, { key: 'asc' }], select: { id: true, key: true, name: true, nameAr: true, budgetUsd: true, enabled: true } }),
    ]);
    return json({
      policies,
      executors,
      departments: depts.map((d) => ({ ...d, killSwitch: policies.departmentKillSwitches[d.key] === true })),
    });
  }, { action: 'config' }],
  ['PUT', 'org/policy', async (req) => {
    const b = await body(req);
    const r = await setCompanyPolicies({ allowedExecutors: b.allowedExecutors, autonomyLimit: b.autonomyLimit, departmentKillSwitches: b.departmentKillSwitches });
    if (r.killedDepartmentIds.length) await stopDepartmentWork(r.killedDepartmentIds);
    if (b.departmentBudgets !== undefined) {
      if (!b.departmentBudgets || typeof b.departmentBudgets !== 'object' || Array.isArray(b.departmentBudgets)) throw new PathError('departmentBudgets must be an object of department keys to a number or null.');
      const depts = await prisma().department.findMany({ select: { key: true } });
      const known = new Set(depts.map((d) => d.key));
      for (const [key, raw] of Object.entries(b.departmentBudgets as Record<string, unknown>)) {
        if (!known.has(key)) throw new PathError(`Unknown department: ${key}.`);
        if (raw !== null && (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0)) throw new PathError(`Invalid budget for ${key}: use zero or a positive number, or null for no budget.`);
        await prisma().department.update({ where: { key }, data: { budgetUsd: raw === null ? null : Number(raw) } });
      }
    }
    await audit('owner', 'org.policy.update', null, { allowedExecutors: r.policies.allowedExecutors, autonomyLimit: r.policies.autonomyLimit, killedDepartments: Object.keys(r.policies.departmentKillSwitches), changedRoles: r.changedRoles, budgets: b.departmentBudgets !== undefined });
    return json({ policies: r.policies, changedRoles: r.changedRoles, killedDepartments: r.killedDepartmentIds.length });
  }, { action: 'config' }],
  ['GET', 'org/config', async () => json(await exportOrgConfig()), { action: 'config' }],
  ['POST', 'org/config/preview', async (req) => {
    const b = await body(req);
    return json(await previewOrgConfig(typeof b.yaml === 'string' ? b.yaml : ''));
  }, { action: 'config' }],
  ['POST', 'org/config/apply', async (req) => {
    const b = await body(req);
    const r = await applyOrgConfig(typeof b.yaml === 'string' ? b.yaml : '', b.hash);
    const killed = await killedDepartmentIds();
    if (killed.length) await stopDepartmentWork(killed);
    await audit('owner', 'org.config.apply', null, { hash: r.hash, summary: r.summary, changedRoles: r.changedRoles });
    return json(r);
  }, { action: 'config' }],

  // ---------- Control ----------
  ['GET', 'killswitch', async () => json({ on: await getSetting('killSwitch', false) }), { action: 'read' }],
  ['PUT', 'killswitch', async (req) => {
    const b = await body(req);
    await setSetting('killSwitch', b.on === true);
    if (b.on === true) {
      abortAll();
      await stopActiveServerRuns('Kill switch').catch(() => 0);
    }
    await audit('owner', b.on === true ? 'killswitch.on' : 'killswitch.off');
    return json({ on: b.on === true });
  }, { action: 'org' }],
  ['GET', 'activity', async () => {
    const db = prisma();
    const [running, recent, hb, queued, sync] = await Promise.all([
      db.run.findMany({ where: { status: 'running' }, orderBy: { startedAt: 'desc' }, include: { role: { select: { title: true, key: true } }, workItem: { select: { id: true, title: true, orderId: true } } } }),
      db.run.findMany({ where: { status: { not: 'running' } }, orderBy: { startedAt: 'desc' }, take: 40, include: { role: { select: { title: true } }, workItem: { select: { id: true, title: true, orderId: true } } } }),
      getSetting<{ pid: number | null; at: string; active?: number }>('orchestrator', { pid: null, at: '' }),
      db.workItem.count({ where: { status: 'queued', kind: 'task' } }),
      getSetting('lastAutoSync', null),
    ]);
    const online = !!hb.pid && Date.now() - new Date(hb.at).getTime() < 30_000;
    return json({ orchestrator: { ...hb, online }, running: running.map((r) => ({ ...r, log: r.log?.slice(-4000) })), recent: recent.map((r) => ({ ...r, log: undefined, output: undefined })), queued, lastAutoSync: sync, killSwitch: await getSetting('killSwitch', false) });
  }, { action: 'read' }],
  ['GET', 'runs/:id', async (_r, [id]) => json(await prisma().run.findUnique({ where: { id }, include: { role: { select: { title: true } } } })), { action: 'read' }],
];

// Virtual Office routes (one employee per desk) share this module's feature switch.
orgRoutes.push(...officeRoutes);
