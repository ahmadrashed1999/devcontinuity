import { redactDeep, redactSecrets } from '../security/redact';

export type CaptureMode = 'summaries' | 'full';

export function isCaptureMode(v: unknown): v is CaptureMode {
  return v === 'summaries' || v === 'full';
}

/** The company policy can only make capture stricter; a user may choose summaries even when full is allowed. */
export function effectiveCaptureMode(companyMode: CaptureMode, userMode?: CaptureMode | null): CaptureMode {
  if (companyMode === 'summaries') return 'summaries';
  return userMode === 'summaries' ? 'summaries' : 'full';
}

function normalizedPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** Converts a simple path glob (`*`, `**`, `?`, `~`) into a regular expression anchored to the whole path. */
function globToRegex(pattern: string): RegExp {
  let pat = normalizedPath(pattern);
  if (pat.startsWith('~/')) pat = `${normalizedPath(process.env.HOME ?? process.env.USERPROFILE ?? '')}/${pat.slice(2)}`;
  let re = '';
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (c === '*') {
      if (pat[i + 1] === '*') {
        re += '.*';
        i++;
        if (pat[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

/** True when the working directory matches any private project pattern and must never leave the machine. */
export function isPrivateProject(cwd: unknown, patterns: unknown): boolean {
  if (typeof cwd !== 'string' || !cwd.trim() || !Array.isArray(patterns) || !patterns.length) return false;
  const p = normalizedPath(cwd);
  for (const raw of patterns) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const pat = raw.trim();
    if (!/[*?]/.test(pat)) {
      // A plain path means that folder and anything under it.
      const base = normalizedPath(pat);
      if (p === base || p.startsWith(`${base}/`)) return true;
      continue;
    }
    if (globToRegex(pat).test(p)) return true;
  }
  return false;
}

function firstString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

const SUMMARY_MAX = 2000;

/**
 * Builds a summaries-only payload: metadata, counts and a short summary, never full prompt/answer/tool
 * bodies. Secrets are always redacted first.
 */
export function summarizePayload(payload: unknown, record?: { agent?: string; source?: string; event?: string }): Record<string, unknown> {
  const p = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
  const kind = firstString(p.kind) ?? firstString(p.hook_event_name) ?? firstString(p.hookEventName) ?? firstString(p.name) ?? record?.event ?? record?.source ?? 'event';
  const tool = firstString(p.tool) ?? firstString(p.tool_name) ?? firstString(p.toolName) ?? firstString(p.name);
  const file = firstString(p.file) ?? firstString(p.file_path) ?? firstString(p.filePath);
  const rawSummary = firstString(p.summary) ?? firstString(p.title) ?? (kind === 'summary' ? firstString(p.text) ?? firstString(p.content) : undefined);
  const status = firstString(p.status);
  const model = firstString(p.model);
  const filesChanged = Array.isArray(p.filesChanged) ? p.filesChanged.filter((x): x is string => typeof x === 'string').slice(0, 100) : Array.isArray(p.files_changed) ? p.files_changed.filter((x): x is string => typeof x === 'string').slice(0, 100) : undefined;
  const nextSteps = Array.isArray(p.nextSteps) ? p.nextSteps.filter((x): x is string => typeof x === 'string').slice(0, 30) : Array.isArray(p.next_steps) ? p.next_steps.filter((x): x is string => typeof x === 'string').slice(0, 30) : undefined;
  const usage: Record<string, number> = {};
  for (const k of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'costUsd']) {
    if (typeof p[k] === 'number' && Number.isFinite(p[k] as number)) usage[k] = p[k] as number;
  }
  const attrs = p.attributes && typeof p.attributes === 'object' ? (p.attributes as Record<string, unknown>) : {};
  for (const [k, v] of Object.entries(attrs)) {
    if (/^(gen_ai\.usage\.|usage\.)/.test(k) && typeof v === 'number' && Number.isFinite(v)) usage[k.replace(/^gen_ai\.usage\./, '').replace(/\./g, '_')] = v;
  }
  const summary = redactSecrets(rawSummary ?? `${record?.agent ?? 'agent'} ${kind}${tool ? ` (${tool})` : ''}${file ? ` in ${file}` : ''}`).slice(0, SUMMARY_MAX);
  const out: Record<string, unknown> = {
    summarized: true,
    kind: kind === 'summary' ? 'summary' : kind,
    summary,
  };
  if (tool) out.tool = redactSecrets(tool).slice(0, 120);
  if (file) out.file = redactSecrets(file).slice(0, 500);
  if (status) out.status = redactSecrets(status).slice(0, 60);
  if (model) out.model = redactSecrets(model).slice(0, 120);
  if (filesChanged?.length) out.filesChanged = filesChanged.map((f) => redactSecrets(f).slice(0, 500));
  if (nextSteps?.length) out.nextSteps = nextSteps.map((s) => redactSecrets(s).slice(0, 500));
  if (Object.keys(usage).length) out.usage = usage;
  if (p.isError === true || p.is_error === true || p.error != null) out.isError = true;
  if (typeof p.turns === 'number') out.turns = p.turns;
  const title = firstString(p.title);
  if (title) out.title = redactSecrets(title).slice(0, 200);
  return out;
}

export interface UploadRecord {
  source: string;
  agent: string;
  session: string;
  cwd?: string;
  event?: string;
  at?: string;
  payload: Record<string, unknown>;
}

/**
 * Machine-side connector filter: returns null for private projects, always redacts secrets, and in
 * summaries mode replaces full transcripts with a compliant summary payload.
 */
export function filterUploadRecord<T extends UploadRecord>(record: T, opts: { mode: CaptureMode; privateProjects?: string[] }): T | null {
  const cwd = record.cwd ?? firstString(record.payload?.cwd) ?? (Array.isArray(record.payload?.workspace_roots) ? firstString((record.payload.workspace_roots as unknown[])[0]) : undefined);
  if (isPrivateProject(cwd, opts.privateProjects ?? [])) return null;
  const redacted = redactDeep(record) as T;
  if (opts.mode === 'summaries') {
    const summary = summarizePayload(redacted.payload, { agent: redacted.agent, source: redacted.source, event: redacted.event });
    // Keep identifiers and location metadata; the payload is the summary-only shape.
    return { ...redacted, cwd: redacted.cwd ? redactSecrets(redacted.cwd) : undefined, payload: summary } as T;
  }
  return redacted;
}

export class PolicyError extends Error {
  status = 403;
}

/**
 * Server-side policy gate. In summaries mode only payloads produced by the connector filter (marked
 * summarized: true) are accepted; raw transcripts/hook payloads are refused.
 */
export function assertUploadAllowed(mode: CaptureMode, payload: unknown): void {
  if (mode !== 'summaries') return;
  const p = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  if (p.summarized !== true) throw new PolicyError('Company policy allows summaries only; full transcripts are refused.');
}

/** Server-side redaction (always applied again after the machine-side redaction). */
export function redactUpload<T>(value: T): T {
  return redactDeep(value);
}
