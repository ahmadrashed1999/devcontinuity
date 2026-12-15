import { z } from 'zod';
import { agentLabel } from '../adapters';
import { audit } from '../audit';
import type { Actor } from '../auth/context';
import { can } from '../auth/permissions';
import { prisma } from '../db';
import { buildResumeContext, renderContinuationPrompt } from '../handoff/context';
import { appendLive, normalizeAgentId } from '../live/store';
import { projectContext, projectContextForDirectory } from '../memory';
import { searchEvents } from '../search';
import { assertSessionVisible, sessionVisibilityWhere, visibleSessionUserIds } from '../auth/visibility';
import { redactSecrets } from '../security/redact';

export const MCP_TOOL_SCHEMAS = {
  list_projects: z.object({ query: z.string().optional() }),
  find_project_for_directory: z.object({ directory: z.string() }),
  list_sessions: z.object({ project: z.string(), limit: z.number().optional() }),
  get_resume_briefing: z.object({ project: z.string().optional(), session_id: z.string().optional(), agent: z.string().optional() }),
  recent_activity: z.object({ directory: z.string(), limit: z.number().optional() }),
  project_context: z.object({ directory: z.string().optional(), project: z.string().optional(), days: z.number().optional() }),
  log_summary: z.object({
    summary: z.string(),
    title: z.string().optional(),
    status: z.string().optional(),
    files_changed: z.array(z.string()).optional(),
    next_steps: z.array(z.string()).optional(),
    directory: z.string().optional(),
    session_id: z.string().optional(),
  }),
  log_event: z.object({
    kind: z.enum(['prompt', 'assistant', 'tool_call', 'tool_result', 'error', 'meta']),
    text: z.string().optional(),
    tool: z.string().optional(),
    command: z.string().optional(),
    file: z.string().optional(),
    directory: z.string().optional(),
    session_id: z.string().optional(),
  }),
  search_history: z.object({ query: z.string(), project: z.string().optional(), limit: z.number().optional() }),
  search_knowledge: z.object({ query: z.string(), limit: z.number().optional() }),
  list_handoffs: z.object({ project: z.string().optional(), limit: z.number().optional() }),
  list_tasks: z.object({ project: z.string().optional(), status: z.string().optional() }),
  pick_up_task: z.object({ id: z.string().optional() }),
  post_task_result: z.object({ id: z.string(), status: z.enum(['done', 'blocked', 'failed']), result: z.string(), summary: z.string().optional() }),
} as const;

const DESCRIPTIONS: Record<keyof typeof MCP_TOOL_SCHEMAS, string> = {
  list_projects: 'List projects known to DevContinuity with their folder, last activity and task counts.',
  find_project_for_directory: 'Find the DevContinuity project for a working directory (use your current directory).',
  list_sessions: 'List recent sessions of a project (any agent).',
  get_resume_briefing: 'Get a complete continuation briefing for a project or a specific session: last request, last response, unfinished tasks, changed files, errors, Git state and next steps.',
  recent_activity: 'Short version of project_context: what every AI agent did recently in a folder, open tasks and last errors. Call this before starting work to avoid redoing or undoing work another agent did.',
  project_context: 'Shared memory across agents. Call at the START of a task: a compact summary of what each AI agent did recently in this project, summaries agents logged, open tasks, last errors and recently changed files.',
  log_summary: 'Record what you just did in the DevContinuity cross-agent log. Call it when you finish a task (or stop with work left over) so the user and other agents can see and continue it.',
  log_event: 'Record one step (prompt, response, tool call, error) in the DevContinuity cross-agent log. Only needed for agents without hook support.',
  search_history: 'Full-text search across all imported session transcripts (company knowledge in server mode).',
  search_knowledge: 'Search decisions, notes, plans and summaries saved in the knowledge base.',
  list_handoffs: 'List handoff packages created for projects.',
  list_tasks: 'List tasks: with a project, its extracted tasks; without a project, organization work items assigned to you or in your departments.',
  pick_up_task: 'Pick up (claim) a queued organization work item assigned to you or in one of your departments.',
  post_task_result: 'Post the result of a task you picked up or that is assigned to you.',
};

export const MCP_TOOLS = (Object.keys(MCP_TOOL_SCHEMAS) as (keyof typeof MCP_TOOL_SCHEMAS)[]).map((name) => {
  const schema = z.toJSONSchema(MCP_TOOL_SCHEMAS[name]) as Record<string, unknown>;
  delete schema.$schema;
  return { name, description: DESCRIPTIONS[name], inputSchema: schema };
});

export interface McpToolContext {
  actor?: Actor;
  clientAgent?: string;
  defaultSession?: string;
  /** Where log_summary/log_event go; defaults to the local live spool. */
  postLive?: (rec: { source: 'mcp'; agent: string; session: string; cwd?: string; payload: Record<string, unknown> }) => Promise<void> | void;
}

async function project(ref: string) {
  const db = prisma();
  const p = (await db.project.findFirst({ where: { OR: [{ id: ref }, { slug: ref }] } })) ?? (await db.project.findFirst({ where: { OR: [{ name: ref }, { name: { contains: ref } }, { rootPath: { contains: ref } }] }, orderBy: { lastActivityAt: 'desc' } }));
  if (!p) throw new Error(`No project matches "${ref}".`);
  return p;
}

function requireRead(ctx: McpToolContext): void {
  if (ctx.actor && !can(ctx.actor, 'read')) throw new Error('You do not have permission to read company knowledge.');
}

function isCompanyWide(actor: Actor): boolean {
  return actor.kind === 'personal' || actor.kind === 'breakglass' || actor.isAdmin || !!actor.memberships?.some((m) => m.departmentId === null);
}

function taskVisible(actor: Actor | undefined, item: { assigneeUserId: string | null; departmentId: string | null }): boolean {
  if (!actor) return true;
  if (actor.kind === 'personal' || actor.kind === 'breakglass') return true;
  if (actor.kind === 'run') return false;
  if (isCompanyWide(actor)) return true;
  if (actor.userId && item.assigneeUserId === actor.userId) return true;
  if (!item.departmentId) return false;
  return !!actor.memberships?.some((m) => m.departmentId === item.departmentId);
}

function levelInDept(actor: Actor, departmentId: string | null): string | undefined {
  if (actor.kind === 'personal' || actor.kind === 'breakglass' || actor.isAdmin) return 'admin';
  const levels = (actor.memberships ?? []).filter((m) => m.departmentId === null || (departmentId !== null && m.departmentId === departmentId)).map((m) => m.level);
  const order = ['viewer', 'member', 'manager', 'admin'];
  return levels.sort((a, b) => order.indexOf(b) - order.indexOf(a))[0];
}

/** Shared MCP tool implementation used by the stdio server (scripts/mcp.ts) and the HTTP server (/api/mcp). */
export async function callMcpTool(name: string, rawArgs: Record<string, unknown>, ctx: McpToolContext = {}): Promise<string> {
  const schema = (MCP_TOOL_SCHEMAS as Record<string, z.ZodType>)[name];
  if (!schema) throw new Error(`Unknown tool: ${name}`);
  const parsed = schema.safeParse(rawArgs ?? {});
  if (!parsed.success) throw new Error(`Invalid arguments for ${name}: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  const a = parsed.data as Record<string, unknown>;
  const db = prisma();
  switch (name) {
    case 'list_projects': {
      requireRead(ctx);
      const q = typeof a.query === 'string' ? a.query : undefined;
      const rows = await db.project.findMany({ where: q ? { OR: [{ name: { contains: q } }, { rootPath: { contains: q } }] } : {}, orderBy: { lastActivityAt: 'desc' }, take: 60, include: { _count: { select: { sessions: true, tasks: true } } } });
      return rows.map((p) => `${p.slug} | ${p.rootPath} | last ${p.lastActivityAt?.toISOString().slice(0, 10) ?? '-'} | ${p._count.sessions} sessions, ${p._count.tasks} tasks`).join('\n') || 'No projects. Import sessions in DevContinuity first.';
    }
    case 'find_project_for_directory': {
      requireRead(ctx);
      const dir = String(a.directory ?? '').replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
      const all = await db.project.findMany({ where: { pathVerified: true } });
      const best = all.filter((p) => dir === p.pathKey || dir.startsWith(`${p.pathKey}/`)).sort((x, y) => y.pathKey.length - x.pathKey.length)[0];
      return best ? `${best.slug} | ${best.rootPath}` : 'No project matches this directory.';
    }
    case 'list_sessions': {
      requireRead(ctx);
      const p = await project(String(a.project));
      const rows = await db.session.findMany({ where: { projectId: p.id, isSubagent: false, ...(await sessionVisibilityWhere(ctx.actor ?? null)) }, orderBy: { endedAt: 'desc' }, take: Math.min(Number(a.limit) || 15, 50) });
      return rows.map((s) => `${s.id} | ${s.agent} | ${s.endedAt?.toISOString().slice(0, 16) ?? '-'} | ${s.endState} | ${s.title ?? ''}${s.userId ? ` | user ${s.userId}` : ''}`).join('\n');
    }
    case 'get_resume_briefing': {
      requireRead(ctx);
      const projectId = typeof a.project === 'string' && a.project ? (await project(a.project)).id : undefined;
      const sessionId = typeof a.session_id === 'string' ? a.session_id : undefined;
      await assertSessionVisible(sessionId, ctx.actor ?? null);
      if (!projectId && !sessionId) throw new Error('Pass project or session_id.');
      return renderContinuationPrompt(await buildResumeContext({ projectId, sessionId }), typeof a.agent === 'string' ? a.agent : 'generic');
    }
    case 'search_history': {
      requireRead(ctx);
      const projectId = typeof a.project === 'string' && a.project ? (await project(a.project)).id : undefined;
      const r = await searchEvents(String(a.query ?? ''), { projectId, userIds: await visibleSessionUserIds(ctx.actor ?? null), limit: Math.min(Number(a.limit) || 15, 50) });
      return r.hits.map((h) => `[${h.timestamp?.slice(0, 16) ?? '-'}] ${h.projectName ?? '-'} / ${h.sessionTitle ?? h.sessionId} (${h.kind}, session ${h.sessionId} #${h.seq})\n  ${h.snippet.replace(/\s+/g, ' ')}`).join('\n') || 'No matches.';
    }
    case 'search_knowledge': {
      requireRead(ctx);
      const term = String(a.query ?? '').trim();
      if (!term) return 'Pass a query.';
      const limit = Math.min(Number(a.limit) || 15, 50);
      const rows = await db.knowledgeItem.findMany({ where: { OR: [{ title: { contains: term } }, { body: { contains: term } }] }, orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }], take: limit, include: { project: { select: { name: true } } } });
      return rows.map((k) => `[${k.kind}] ${k.title}${k.project ? ` (${k.project.name})` : ''} — ${redactSecrets(k.body).replace(/\s+/g, ' ').slice(0, 240)}`).join('\n') || 'No knowledge matches.';
    }
    case 'recent_activity': {
      requireRead(ctx);
      return projectContextForDirectory(String(a.directory ?? ''), { perAgent: Math.min(Number(a.limit) || 2, 10), days: 7 });
    }
    case 'project_context': {
      requireRead(ctx);
      if (typeof a.project === 'string' && a.project) return projectContext((await project(a.project)).id, { perAgent: 3, days: Math.min(Number(a.days) || 14, 90) });
      return projectContextForDirectory(String(a.directory ?? ''), { perAgent: 3, days: Math.min(Number(a.days) || 14, 90) });
    }
    case 'log_summary':
    case 'log_event': {
      const rawAgent = ctx.clientAgent ?? 'unknown';
      const agent = normalizeAgentId(rawAgent);
      const session = typeof a.session_id === 'string' && a.session_id ? a.session_id : ctx.defaultSession ?? `mcp-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      const cwd = typeof a.directory === 'string' ? a.directory : undefined;
      const payload =
        name === 'log_summary'
          ? {
              kind: 'summary',
              text: String(a.summary ?? ''),
              summary: String(a.summary ?? ''),
              summarized: true,
              title: a.title,
              status: a.status,
              filesChanged: a.files_changed,
              nextSteps: a.next_steps,
              cwd,
            }
          : { kind: a.kind, text: a.text, tool: a.tool, command: a.command, file: a.file, cwd };
      if (ctx.postLive) await ctx.postLive({ source: 'mcp', agent, session, cwd, payload: payload as Record<string, unknown> });
      else appendLive({ source: 'mcp', agent, session, cwd, payload });
      return `Logged to DevContinuity as ${agentLabel(agent)} (session ${session}).`;
    }
    case 'list_handoffs': {
      requireRead(ctx);
      const projectId = typeof a.project === 'string' && a.project ? (await project(a.project)).id : undefined;
      const rows = await db.handoff.findMany({ where: { projectId }, orderBy: { createdAt: 'desc' }, take: Math.min(Number(a.limit) || 20, 50), include: { project: { select: { name: true } } } });
      return rows.map((h) => `${h.id} | ${h.project.name} | ${h.targetAgent} | ${h.createdAt.toISOString().slice(0, 16)}`).join('\n') || 'No handoffs.';
    }
    case 'list_tasks': {
      requireRead(ctx);
      const status = typeof a.status === 'string' ? a.status : undefined;
      if (typeof a.project === 'string' && a.project) {
        const p = await project(a.project);
        const rows = await db.task.findMany({ where: { projectId: p.id, status }, orderBy: { occurredAt: 'desc' }, take: 80 });
        return rows.map((t) => `[${t.status} / ${t.verification}] ${t.title}`).join('\n') || 'No tasks.';
      }
      const all = await db.workItem.findMany({ where: { kind: 'task', ...(status ? { status } : {}) }, orderBy: [{ priority: 'desc' }, { updatedAt: 'desc' }], take: 200 });
      const rows = all.filter((w) => taskVisible(ctx.actor, w)).slice(0, 80);
      return rows.map((w) => `${w.id} | [${w.status}] ${w.title}${w.roleKey ? ` | role ${w.roleKey}` : ''}${w.assigneeUserId ? ` | assigned ${w.assigneeUserId}` : ''}`).join('\n') || 'No tasks.';
    }
    case 'pick_up_task': {
      if (!ctx.actor || ctx.actor.kind !== 'user' || !ctx.actor.userId) throw new Error('pick_up_task needs a signed-in user token.');
      const actor = ctx.actor;
      const userId = actor.userId!;
      const id = typeof a.id === 'string' ? a.id : undefined;
      const where = id ? { id } : { status: 'queued', kind: 'task' };
      const candidates = await db.workItem.findMany({ where, orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }], take: id ? 1 : 50 });
      const task = candidates.find((w) => {
        if (!taskVisible(actor, w)) return false;
        if (w.assigneeUserId && w.assigneeUserId !== userId) return false;
        return true;
      });
      if (!task) throw new Error('No available task.');
      if (task.status !== 'queued') throw new Error('Task is not queued.');
      if (task.departmentId && task.assigneeUserId !== userId && levelInDept(actor, task.departmentId) === undefined) throw new Error('You do not have access to this department.');
      if (task.departmentId && task.assigneeUserId !== userId && !can(actor, 'workitem.claim', task.departmentId)) throw new Error('You need Member access or higher in this department to pick up tasks.');
      if (!task.departmentId && task.assigneeUserId !== userId && !can(actor, 'write')) throw new Error('You do not have permission to pick up tasks.');
      const now = new Date();
      const leaseMs = 2 * 60_000;
      const claimed = await db.workItem.updateMany({
        where: { id: task.id, status: 'queued', OR: [{ claimedUntil: null }, { claimedUntil: { lt: now } }] },
        data: { status: 'running', claimedBy: `mcp:${userId}`, claimedUntil: new Date(now.getTime() + leaseMs), attempts: { increment: 1 } },
      });
      if (claimed.count !== 1) throw new Error('Task was already picked up by someone else.');
      const fresh = await db.workItem.findUniqueOrThrow({ where: { id: task.id } });
      await audit(actor.email ?? actor.label, 'mcp.task.pick', task.id, { roleKey: task.roleKey });
      return JSON.stringify({ id: fresh.id, title: fresh.title, description: fresh.description, acceptance: fresh.acceptance, roleKey: fresh.roleKey, departmentId: fresh.departmentId, orderId: fresh.orderId, status: fresh.status });
    }
    case 'post_task_result': {
      if (!ctx.actor || ctx.actor.kind !== 'user' || !ctx.actor.userId) throw new Error('post_task_result needs a signed-in user token.');
      const actor = ctx.actor;
      const id = String(a.id ?? '');
      const task = await db.workItem.findUnique({ where: { id } });
      if (!task) throw new Error('Task not found.');
      const mine = task.assigneeUserId === actor.userId || task.claimedBy === `mcp:${actor.userId}`;
      const deptOk = task.departmentId ? can(actor, 'workitem.result', task.departmentId) : false;
      if (!mine && !deptOk) throw new Error('This task is not assigned to you or picked up by you.');
      const result = redactSecrets(String(a.result ?? '')).slice(0, 200_000);
      const status = a.status === 'done' ? 'done' : a.status === 'blocked' ? 'blocked' : 'failed';
      const ev = (() => {
        try {
          return JSON.parse(task.evidence ?? '{}') as Record<string, unknown>;
        } catch {
          return {} as Record<string, unknown>;
        }
      })();
      ev.work = { status, summary: redactSecrets(String(a.summary ?? result.slice(0, 600))).slice(0, 4000), executor: 'mcp' };
      await db.workItem.update({ where: { id }, data: { result, status, evidence: JSON.stringify(ev), claimedBy: null, claimedUntil: null } });
      await audit(actor.email ?? actor.label, 'mcp.task.result', id, { status });
      return `Recorded ${status} for task ${id}.`;
    }
  }
  throw new Error(`Unknown tool: ${name}`);
}
