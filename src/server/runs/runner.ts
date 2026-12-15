import { assertRunBudget } from '../ai/gateway';
import { prisma } from '../db';
import { runnerConfig, startEcsRunTask, stopEcsRunTask } from './ecs';
import { issueRunToken, revokeRunToken } from './tokens';

export const RUNNER_REPORT_POLL_MS = Number(process.env.DEVCONTINUITY_RUNNER_POLL_MS) || 1000;
export const RUNNER_TIMEOUT_MS = Number(process.env.DEVCONTINUITY_RUNNER_TIMEOUT_MS) || 45 * 60_000;

export interface ServerRunResult {
  status: 'done' | 'blocked' | 'incomplete';
  summary: string;
  diff?: string;
  filesChanged?: string[];
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Runs one CLI agent task in an isolated ECS container (server mode): issues a run-scoped expiring
 * token, starts the dedicated task, waits for the runner to post its report through the API, and
 * stops/expires everything on cancellation or timeout. Department and global budgets are checked first.
 */
export async function runServerCliRun(input: { runId: string; executor: string; departmentId?: string | null; log: (line: string) => void; signal?: AbortSignal }): Promise<ServerRunResult> {
  const cfg = runnerConfig();
  if (!cfg) throw new Error('Server-side CLI agents are not configured. Set the DEVCONTINUITY_RUNNER_* environment variables (see docs/DEPLOY-AWS.md).');
  await assertRunBudget(input.departmentId);
  const { token } = await issueRunToken(input.runId);
  let taskArn: string | null = null;
  try {
    const started = await startEcsRunTask({ runId: input.runId, token, executor: input.executor });
    taskArn = started.taskArn;
    await prisma().run.update({ where: { id: input.runId }, data: { taskArn } });
    input.log(`started isolated task for ${input.executor}: ${taskArn}`);
    const deadline = Date.now() + RUNNER_TIMEOUT_MS;
    for (;;) {
      if (input.signal?.aborted) {
        await stopEcsRunTask(taskArn, 'Run cancelled');
        await revokeRunToken(input.runId);
        throw Object.assign(new Error('Run cancelled.'), { name: 'AbortError' });
      }
      const run = await prisma().run.findUnique({ where: { id: input.runId }, select: { report: true } });
      if (run?.report) {
        await revokeRunToken(input.runId);
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(run.report) as Record<string, unknown>;
        } catch {
          throw new Error('The isolated agent posted an invalid report.');
        }
        const status = parsed.status === 'done' ? 'done' : parsed.status === 'blocked' ? 'blocked' : 'incomplete';
        return {
          status,
          summary: typeof parsed.summary === 'string' ? parsed.summary : '',
          ...(typeof parsed.diff === 'string' ? { diff: parsed.diff } : {}),
          ...(Array.isArray(parsed.filesChanged) ? { filesChanged: parsed.filesChanged.map(String).slice(0, 2000) } : {}),
        };
      }
      if (Date.now() > deadline) {
        await stopEcsRunTask(taskArn, 'Run timed out');
        await revokeRunToken(input.runId);
        throw new Error('The isolated agent run timed out.');
      }
      await sleep(RUNNER_REPORT_POLL_MS, input.signal);
    }
  } catch (e) {
    await revokeRunToken(input.runId);
    if (taskArn && (e as Error).name !== 'AbortError') await stopEcsRunTask(taskArn, (e as Error).message).catch(() => false);
    throw e;
  }
}

/** Kill switch: stops running ECS runs (all, or only those of the given departments) and expires their tokens. Safe to call from the API and worker. */
export async function stopActiveServerRuns(reason = 'Kill switch', opts: { departmentIds?: string[] } = {}): Promise<number> {
  const db = prisma();
  const runs = await db.run.findMany({
    where: { status: 'running', taskArn: { not: null }, ...(opts.departmentIds ? { workItem: { departmentId: { in: opts.departmentIds } } } : {}) },
    select: { id: true, taskArn: true, workItemId: true },
  });
  let stopped = 0;
  for (const r of runs) {
    await stopEcsRunTask(r.taskArn, reason);
    await db.run.update({ where: { id: r.id }, data: { status: 'cancelled', error: `${reason}: stopped the isolated task.`, finishedAt: new Date(), tokenExpiresAt: new Date(Date.now() - 1000) } }).catch(() => undefined);
    if (r.workItemId) {
      await db.workItem.updateMany({ where: { id: r.workItemId, status: 'running' }, data: { status: 'queued', claimedBy: null, claimedUntil: null } }).catch(() => undefined);
    }
    stopped++;
  }
  return stopped;
}
