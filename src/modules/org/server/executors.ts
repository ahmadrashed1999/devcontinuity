import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { findAgent, findCommand } from '@/server/agents/binaries';
import { getSetting } from '@/server/db';
import { redactSecrets } from '@/server/security/redact';

/**
 * CLI executors: delegate a task to Claude Code, Codex or OpenCode running headless inside the
 * sandbox worktree. The prompt is sent on stdin (no shell quoting of task text). Whatever account
 * the CLI is signed in to is used, so when the Claude account is back, switching roles to
 * "claude-code" is all that is needed.
 */

export const CLI_EXECUTORS = ['claude-code', 'codex', 'opencode'] as const;
export type BuiltinCliExecutor = (typeof CLI_EXECUTORS)[number];
/** Owner-defined agents are referenced from a role as "custom:<key>". */
export type CliExecutor = BuiltinCliExecutor | `custom:${string}`;
export const CUSTOM_PREFIX = 'custom:';

/**
 * Any other command-line agent, configured by the owner. The prompt is never put on the command line
 * (no shell quoting of task text): it goes to stdin, or to a file whose path replaces {promptFile}.
 */
export interface CustomExecutor {
  key: string;
  name: string;
  command: string;
  args: string[];
  input: 'stdin' | 'file';
}

/** Starting points for popular CLIs. Flags change between versions, so they are added as editable entries. */
export const EXECUTOR_PRESETS: CustomExecutor[] = [
  { key: 'gemini-cli', name: 'Gemini CLI', command: 'gemini', args: ['--approval-mode', 'auto_edit'], input: 'stdin' },
  { key: 'qwen-code', name: 'Qwen Code', command: 'qwen', args: ['--approval-mode', 'auto_edit'], input: 'stdin' },
  { key: 'aider', name: 'Aider', command: 'aider', args: ['--yes-always', '--no-auto-commits', '--no-pretty', '--message-file', '{promptFile}'], input: 'file' },
];

const KEY_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Validates owner input (trust boundary): returns a clean list or throws with a readable message. */
export function cleanCustomExecutors(raw: unknown): CustomExecutor[] {
  if (!Array.isArray(raw) || raw.length > 30) throw new Error('Send a list of up to 30 agents.');
  const seen = new Set<string>();
  return raw.map((r, i) => {
    const o = (r ?? {}) as Record<string, unknown>;
    const key = String(o.key ?? '').trim().toLowerCase();
    const name = String(o.name ?? '').trim().slice(0, 60);
    const command = String(o.command ?? '').trim();
    const args = Array.isArray(o.args) ? o.args.map((a) => String(a)) : [];
    if (!KEY_RE.test(key) || seen.has(key)) throw new Error(`Agent ${i + 1}: the key must be unique, lowercase letters, digits or dashes.`);
    if (!name || !command || command.length > 500 || /[\r\n]/.test(command)) throw new Error(`Agent ${i + 1}: name and command are required.`);
    if (args.length > 40 || args.some((a) => a.length > 500 || /[\r\n]/.test(a))) throw new Error(`Agent ${i + 1}: too many or too long arguments.`);
    const input = o.input === 'file' ? 'file' : 'stdin';
    if (input === 'file' && !args.includes('{promptFile}')) throw new Error(`Agent ${i + 1}: "file" input needs a {promptFile} argument.`);
    seen.add(key);
    return { key, name, command, args, input };
  });
}

export const getCustomExecutors = () => getSetting<CustomExecutor[]>('customExecutors', []);

export function isCliExecutor(e: string | null | undefined): e is CliExecutor {
  return !!e && ((CLI_EXECUTORS as readonly string[]).includes(e) || (e.startsWith(CUSTOM_PREFIX) && KEY_RE.test(e.slice(CUSTOM_PREFIX.length))));
}

function argsFor(exec: BuiltinCliExecutor, cwd: string, outFile: string): string[] {
  switch (exec) {
    case 'claude-code':
      return ['-p', '--permission-mode', 'acceptEdits', '--output-format', 'text'];
    case 'codex':
      return ['exec', '-C', cwd, '-s', 'workspace-write', '--skip-git-repo-check', '-o', outFile, '-'];
    case 'opencode':
      return ['run'];
  }
}

export async function runCliExecutor(exec: CliExecutor, cwd: string, prompt: string, log: (l: string) => void, signal?: AbortSignal, customExecutors?: CustomExecutor[]): Promise<{ ok: boolean; output: string }> {
  const outFile = path.join(cwd, '..', `.${path.basename(cwd)}-last-message.txt`);
  let binPath: string;
  let args: string[];
  let stdinPrompt = prompt;
  let promptFile: string | null = null;
  if (exec.startsWith(CUSTOM_PREFIX)) {
    const def = (customExecutors ?? (await getCustomExecutors())).find((c) => c.key === exec.slice(CUSTOM_PREFIX.length));
    if (!def) throw new Error(`Agent "${exec}" is not configured any more (Office → Agents).`);
    const found = findCommand(def.command);
    if (!found) throw new Error(`${def.name}: command "${def.command}" was not found. Install it or enter its full path (Office → Agents).`);
    binPath = found;
    if (def.input === 'file') {
      promptFile = path.join(cwd, '..', `.${path.basename(cwd)}-prompt.md`);
      fs.writeFileSync(promptFile, prompt);
      stdinPrompt = '';
    }
    args = def.args.map((a) => a.replaceAll('{cwd}', cwd).replaceAll('{promptFile}', promptFile ?? ''));
  } else {
    const bin = await findAgent(exec as BuiltinCliExecutor);
    if (!bin.path || bin.kind !== 'cli') throw new Error(`${exec} CLI is not installed or not found (Settings → Agents). The desktop app cannot run headless tasks.`);
    binPath = bin.path;
    args = argsFor(exec as BuiltinCliExecutor, cwd, outFile);
  }
  const bin = { path: binPath };
  const isPs1 = /\.ps1$/i.test(bin.path);
  const isCmd = /\.cmd$/i.test(bin.path);
  const [cmd, full] = isPs1 ? ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', bin.path, ...args]] : isCmd ? ['cmd.exe', ['/d', '/s', '/c', bin.path, ...args]] : [bin.path, args];
  log(`starting ${exec} headless in ${cwd}`);
  return new Promise((resolve) => {
    const child = spawn(cmd, full as string[], { cwd, windowsHide: true, env: { ...process.env, CI: '1', NO_COLOR: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    const add = (b: Buffer) => {
      const s = b.toString('utf8');
      out += s;
      if (out.length > 300_000) out = out.slice(-150_000);
      for (const line of s.split('\n').filter((l) => l.trim()).slice(0, 5)) log(`${exec}: ${redactSecrets(line).slice(0, 300)}`);
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    child.stdin.write(stdinPrompt);
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 45 * 60_000);
    signal?.addEventListener('abort', () => child.kill());
    child.on('close', (code) => {
      clearTimeout(timer);
      if (promptFile) fs.rmSync(promptFile, { force: true });
      let final = out;
      if (exec === 'codex' && fs.existsSync(outFile)) {
        final = `${fs.readFileSync(outFile, 'utf8')}\n\n--- log tail ---\n${out.slice(-4000)}`;
        fs.rmSync(outFile, { force: true });
      }
      resolve({ ok: code === 0, output: redactSecrets(final).slice(-40_000) });
    });
    child.on('error', (e) => resolve({ ok: false, output: e.message }));
  });
}
