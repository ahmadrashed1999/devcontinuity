#!/usr/bin/env node
/**
 * Isolated agent run worker (server mode): one ECS task per CLI agent run. Fetches the task prompt
 * with its run-scoped token, clones the company repository when the task is a code task, runs the
 * configured CLI executor (Claude Code, Codex, OpenCode or a custom agent), and posts the result,
 * diff and log back through the API. The token expires when the run ends.
 */
import './_env';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCliExecutor, type CliExecutor, type CustomExecutor } from '@/modules/org/server/executors';
import { redactSecrets } from '@/server/security/redact';

const apiFetch = (url: string, token: string, init: RequestInit = {}) =>
  fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(60_000),
  });

function git(dir: string, args: string[], timeout = 60_000): string {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout, maxBuffer: 16 * 1024 * 1024 });
}

async function main() {
  const runId = process.env.DC_RUN_ID?.trim();
  const token = process.env.DC_RUN_TOKEN?.trim();
  const serverUrl = (process.env.DC_SERVER_URL?.trim() || '').replace(/\/+$/, '');
  if (!runId || !token || !serverUrl) throw new Error('DC_RUN_ID, DC_RUN_TOKEN and DC_SERVER_URL are required.');
  const logs: string[] = [];
  let workDir = '';
  let reported = false;
  const report = async (body: Record<string, unknown>) => {
    const res = await apiFetch(`${serverUrl}/api/runs/${encodeURIComponent(runId)}/report`, token, { method: 'POST', body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`Could not post the run report (${res.status}).`);
    reported = true;
  };
  try {
    const ctxRes = await apiFetch(`${serverUrl}/api/runs/${encodeURIComponent(runId)}/context`, token);
    if (!ctxRes.ok) throw new Error(`Could not load the run context (${ctxRes.status}).`);
    const ctx = (await ctxRes.json()) as { mode: 'code' | 'document'; prompt: string; executor: string; repoUrl?: string | null; repoRef?: string | null; customExecutors?: CustomExecutor[] };
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-run-'));
    workDir = scratch;
    let target = path.join(scratch, 'work');
    if (ctx.mode === 'code' && ctx.repoUrl) {
      const cloneArgs = ['clone', '--depth', '1', ...(ctx.repoRef ? ['--branch', ctx.repoRef] : []), ctx.repoUrl, target];
      logs.push(`cloning repository into ${target}`);
      const gitEnv: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
      const gitToken = process.env.GIT_TOKEN?.trim();
      if (gitToken) {
        // Pass a private-repo token through git config environment variables, never argv or logs.
        gitEnv.GIT_CONFIG_COUNT = '1';
        gitEnv.GIT_CONFIG_KEY_0 = 'http.extraheader';
        gitEnv.GIT_CONFIG_VALUE_0 = `Authorization: Bearer ${gitToken}`;
      }
      execFileSync('git', cloneArgs, { encoding: 'utf8', env: gitEnv, timeout: 10 * 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
      target = path.join(target, '.');
    } else {
      fs.mkdirSync(target, { recursive: true });
    }
    const result = await runCliExecutor(ctx.executor as CliExecutor, target, ctx.prompt, (line) => logs.push(redactSecrets(line)), undefined, ctx.customExecutors ?? []);
    let diff: string | undefined;
    let filesChanged: string[] | undefined;
    const repoDir = ctx.mode === 'code' && ctx.repoUrl ? path.join(scratch, 'work') : null;
    if (repoDir && fs.existsSync(path.join(repoDir, '.git'))) {
      try {
        git(repoDir, ['add', '-A']);
        diff = git(repoDir, ['diff', '--cached']);
        filesChanged = git(repoDir, ['diff', '--cached', '--name-only']).split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 2000);
      } catch (e) {
        logs.push(`could not compute the diff: ${redactSecrets((e as Error).message)}`);
      }
    }
    await report({ status: result.ok ? 'done' : 'failed', summary: result.output, ...(diff !== undefined ? { diff } : {}), ...(filesChanged ? { filesChanged } : {}), log: logs.join('\n').slice(-120_000) });
  } catch (e) {
    const message = redactSecrets((e as Error).message ?? String(e));
    logs.push(message);
    if (!reported) {
      try {
        await report({ status: 'failed', summary: message, log: logs.join('\n').slice(-120_000) });
      } catch {
        /* the server will time the run out */
      }
    }
    throw new Error(message);
  } finally {
    if (workDir) fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 2 });
  }
}

main().catch((e) => {
  console.error(`run-task failed: ${redactSecrets((e as Error).message)}`);
  process.exitCode = 1;
});
