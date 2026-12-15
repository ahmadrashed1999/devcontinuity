import type { NextRequest } from 'next/server';
import { currentActor } from '../auth/context';
import { serverMode } from '../config';
import { prisma } from '../db';
import { emptyInbox, getInbox } from '../inbox';
import { pageQuery } from '../pagination';
import type { Route } from './routes';
import { submitHumanTask } from '@/modules/org/server/engine';
import { audit } from '../audit';

const json = (data: unknown, status = 200) => Response.json(data, { status });
async function body(req: NextRequest): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export const inboxRoutes: Route[] = [
  ['GET', 'inbox', async (req) => {
    if (!serverMode()) return json(emptyInbox());
    const actor = currentActor();
    if (!actor || actor.kind !== 'user') return json({ error: 'Sign in as a person to see your inbox.' }, 403);
    const q = pageQuery(req.nextUrl, 20);
    return json(await getInbox(actor, { limit: q.limit, cursor: q.cursor }));
  }, { action: 'inbox' }],

  // Submit a result for a waiting human task, or approve / request changes on a human review.
  ['POST', 'inbox/tasks/:id/result', async (req, [id]) => {
    if (!serverMode()) return json({ error: 'The inbox is only available in server mode.' }, 400);
    const actor = currentActor();
    const b = await body(req);
    const r = await submitHumanTask(id, actor, {
      action: typeof b.action === 'string' ? b.action : undefined,
      result: typeof b.result === 'string' ? b.result : undefined,
      comment: typeof b.comment === 'string' ? b.comment : undefined,
    });
    return json(r);
  }, { action: 'inbox' }],

  ['POST', 'inbox/mentions/read-all', async () => {
    if (!serverMode()) return json({ ok: true });
    const actor = currentActor();
    if (!actor || actor.kind !== 'user' || !actor.userId) return json({ error: 'Sign in as a person.' }, 403);
    const r = await prisma().inboxMention.updateMany({ where: { userId: actor.userId, readAt: null }, data: { readAt: new Date() } });
    await audit(actor.email ?? actor.label, 'inbox.mentions.read_all', actor.userId, { count: r.count });
    return json({ ok: true, updated: r.count });
  }, { action: 'inbox' }],

  ['POST', 'inbox/mentions/:id/read', async (_req, [id]) => {
    if (!serverMode()) return json({ ok: true });
    const actor = currentActor();
    if (!actor || actor.kind !== 'user' || !actor.userId) return json({ error: 'Sign in as a person.' }, 403);
    const r = await prisma().inboxMention.updateMany({ where: { id, userId: actor.userId, readAt: null }, data: { readAt: new Date() } });
    return json({ ok: true, updated: r.count });
  }, { action: 'inbox' }],
];
