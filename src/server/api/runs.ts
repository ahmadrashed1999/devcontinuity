import type { NextRequest } from 'next/server';
import { buildRunContext } from '@/modules/org/server/engine';
import { audit } from '../audit';
import { currentActor } from '../auth/context';
import { prisma } from '../db';
import { redactSecrets } from '../security/redact';
import type { Route } from './routes';

const json = (data: unknown, status = 200) => Response.json(data, { status });
async function body(req: NextRequest): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export const runRoutes: Route[] = [
  // A run-scoped token can read only its own run context.
  ['GET', 'runs/:id/context', async (_req, [id]) => {
    const actor = currentActor();
    if (!actor || actor.kind !== 'run' || actor.runId !== id) return json({ error: 'This run token does not belong to that run.' }, 403);
    return json(await buildRunContext(id));
  }, { action: 'run.report' }],

  // The isolated container posts its result and diff here, then its token is expired.
  ['POST', 'runs/:id/report', async (req, [id]) => {
    const actor = currentActor();
    if (!actor || actor.kind !== 'run' || actor.runId !== id) return json({ error: 'This run token does not belong to that run.' }, 403);
    const b = await body(req);
    const status = ['done', 'blocked', 'failed'].includes(String(b.status)) ? String(b.status) : 'failed';
    const summary = typeof b.summary === 'string' ? redactSecrets(b.summary).slice(0, 60_000) : '';
    const diff = typeof b.diff === 'string' ? redactSecrets(b.diff).slice(0, 500_000) : undefined;
    const filesChanged = Array.isArray(b.filesChanged) ? b.filesChanged.filter((x): x is string => typeof x === 'string').map((x) => redactSecrets(x).slice(0, 500)).slice(0, 2000) : undefined;
    const log = typeof b.log === 'string' ? redactSecrets(b.log).slice(-120_000) : undefined;
    const costUsd = typeof b.costUsd === 'number' && Number.isFinite(b.costUsd) && b.costUsd >= 0 ? Math.min(b.costUsd, 1_000_000) : undefined;
    const run = await prisma().run.findUnique({
      where: { id },
      include: { workItem: { select: { departmentId: true, projectId: true } }, role: { select: { departmentId: true } } },
    });
    if (!run) return json({ error: 'Run not found.' }, 404);
    const report = JSON.stringify({ status, summary, ...(diff !== undefined ? { diff } : {}), ...(filesChanged?.length ? { filesChanged } : {}), ...(costUsd !== undefined ? { costUsd } : {}) });
    await prisma().run.update({
      where: { id },
      data: {
        report,
        ...(log ? { log: `${run.log ?? ''}${run.log ? '\n' : ''}${log}`.slice(-160_000) } : {}),
        tokenExpiresAt: new Date(Date.now() - 1000),
      },
    });
    if (costUsd && costUsd > 0) {
      await prisma().usageRecord.create({
        data: {
          providerKind: 'cli',
          model: run.executor,
          job: 'worker',
          projectId: run.workItem?.projectId ?? null,
          departmentId: run.workItem?.departmentId ?? run.role?.departmentId ?? null,
          roleId: run.roleId,
          runId: run.id,
          costUsd,
        },
      });
    }
    await audit('owner', 'run.report', id, { status, summaryLength: summary.length, diffLength: diff?.length ?? 0 });
    return json({ ok: true });
  }, { action: 'run.report' }],
];
