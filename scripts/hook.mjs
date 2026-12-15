#!/usr/bin/env node
/**
 * DevContinuity hook recorder. Agents run it as a hook command and pipe the event JSON to stdin:
 *
 *   node "<repo>/scripts/hook.mjs" <agent> [event]
 *   node "<data>/bin/devcontinuity-hook.mjs" <agent>     (npm installation)
 *
 * Personal mode: appends the payload unchanged to data/live/<agent>/<session>.jsonl and exits 0
 * without printing anything, so it can never block or alter the agent. It needs no running server
 * and no dependencies; the DevContinuity importer normalizes the records later.
 *
 * Company connector mode (data/connector.json written by `devcontinuity connect --server`):
 * applies the local privacy rules (private projects, secret redaction, summaries-only) and posts
 * to the company server with Authorization: Bearer <token>. If the server is unreachable it falls
 * back to the local spool so nothing is lost.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_STDIN = 8 * 1024 * 1024;
const MAX_STRING = 200_000;
const SUMMARY_MAX = 2000;

const here = path.dirname(fileURLToPath(import.meta.url));
// npm installations copy this file to <data>/bin/devcontinuity-hook.mjs and fill in the line below,
// so agents keep logging even after npx clears its cache.
const INSTALLED_DATA_DIR = null;
const dataDir = process.env.DEVCONTINUITY_DATA_DIR?.trim() || INSTALLED_DATA_DIR || path.join(here, '..', 'data');

const safe = (v, fallback) => {
  const s = typeof v === 'string' || typeof v === 'number' ? String(v) : '';
  return s.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[._]+/, '').slice(0, 100) || fallback;
};

function clip(v, depth = 0) {
  if (typeof v === 'string') return v.length > MAX_STRING ? `${v.slice(0, MAX_STRING)}…[clipped ${v.length - MAX_STRING} chars]` : v;
  if (depth > 12 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.slice(0, 5000).map((x) => clip(x, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = clip(x, depth + 1);
  return out;
}

// ---- Company connector privacy rules (kept dependency-free; mirrors src/server/connector/privacy.ts) ----
const REDACT_RULES = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, '[REDACTED:private-key]'],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}/g, '[REDACTED:anthropic-key]'],
  [/\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{24,}/g, '[REDACTED:api-key]'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g, '[REDACTED:github-token]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED:aws-key]'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '[REDACTED:google-key]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[REDACTED:slack-token]'],
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/g, '[REDACTED:stripe-key]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[REDACTED:jwt]'],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{20,}/g, '$1[REDACTED:bearer]'],
  [/\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@'"]{1,80}:)([^\s@/'"]{3,})(@)/gi, '$1[REDACTED:password]$3'],
  [/\b([A-Z][A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|PWD)[A-Z0-9_]*[ \t]*=[ \t]*)(["']?)([^\s"']{6,})\2/g, '$1$2[REDACTED:secret]$2'],
  [/((?:api[_-]?key|secret|token|passwd|password|private[_-]?key)["']?\s*[:=]\s*)(["'])([^"'\s]{8,})\2/gi, '$1$2[REDACTED:secret]$2'],
];

export function redactForConnector(input) {
  if (typeof input !== 'string' || !input) return input;
  let out = input;
  for (const [re, rep] of REDACT_RULES) {
    re.lastIndex = 0;
    out = out.replace(re, rep);
  }
  return out;
}

export function redactDeepForConnector(value) {
  if (typeof value === 'string') return redactForConnector(value);
  if (Array.isArray(value)) return value.map((v) => redactDeepForConnector(v));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactDeepForConnector(v);
    return out;
  }
  return value;
}

function normalizedPath(p) {
  return String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function globToRegex(pattern) {
  let pat = normalizedPath(pattern);
  if (pat.startsWith('~/')) pat = `${normalizedPath(process.env.HOME || process.env.USERPROFILE || '')}/${pat.slice(2)}`;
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

export function isPrivatePath(cwd, patterns) {
  if (typeof cwd !== 'string' || !cwd.trim() || !Array.isArray(patterns) || !patterns.length) return false;
  const p = normalizedPath(cwd);
  for (const raw of patterns) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const pat = raw.trim();
    if (!/[*?]/.test(pat)) {
      const base = normalizedPath(pat);
      if (p === base || p.startsWith(`${base}/`)) return true;
    } else if (globToRegex(pat).test(p)) return true;
  }
  return false;
}

function summarizePayload(payload, agent, source) {
  const p = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const first = (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const kind = first(p.kind) || first(p.hook_event_name) || first(p.hookEventName) || first(p.name) || source || 'event';
  const tool = first(p.tool) || first(p.tool_name) || first(p.toolName) || first(p.name);
  const file = first(p.file) || first(p.file_path) || first(p.filePath);
  const rawSummary = first(p.summary) || first(p.title) || (kind === 'summary' ? first(p.text) || first(p.content) : undefined);
  const out = { summarized: true, kind, summary: redactForConnector(rawSummary || `${agent} ${kind}${tool ? ` (${tool})` : ''}${file ? ` in ${file}` : ''}`).slice(0, SUMMARY_MAX) };
  for (const [key, value] of [['tool', tool], ['file', file], ['status', first(p.status)], ['model', first(p.model)], ['title', first(p.title)]]) {
    if (value) out[key] = redactForConnector(value).slice(0, key === 'title' ? 200 : 500);
  }
  const filesChanged = Array.isArray(p.filesChanged) ? p.filesChanged : Array.isArray(p.files_changed) ? p.files_changed : null;
  if (filesChanged) out.filesChanged = filesChanged.filter((x) => typeof x === 'string').slice(0, 100).map((x) => redactForConnector(x).slice(0, 500));
  const nextSteps = Array.isArray(p.nextSteps) ? p.nextSteps : Array.isArray(p.next_steps) ? p.next_steps : null;
  if (nextSteps) out.nextSteps = nextSteps.filter((x) => typeof x === 'string').slice(0, 30).map((x) => redactForConnector(x).slice(0, 500));
  if (p.isError === true || p.is_error === true || p.error != null) out.isError = true;
  return out;
}

/**
 * Machine-side filter used by the hook in connector mode. Returns null when the working directory
 * is a private project; otherwise redacts secrets and (in summaries mode) sends only a summary.
 */
export function filterHookRecordForUpload(record, connector) {
  const cwd = record.cwd || (record.payload && typeof record.payload.cwd === 'string' ? record.payload.cwd : undefined);
  if (isPrivatePath(cwd, connector.privateProjects || [])) return null;
  const redacted = redactDeepForConnector({ ...record, cwd: cwd ? redactForConnector(cwd) : undefined, payload: clip(record.payload) });
  const mode = connector.privacy?.mode === 'summaries' ? 'summaries' : 'full';
  if (mode === 'summaries') return { ...redacted, payload: summarizePayload(redacted.payload, redacted.agent, redacted.source) };
  return redacted;
}

function readConnector() {
  try {
    const file = path.join(dataDir, 'connector.json');
    if (!fs.existsSync(file)) return null;
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!c || typeof c.serverUrl !== 'string' || typeof c.token !== 'string' || !/^https?:\/\//.test(c.serverUrl) || c.token.length < 20) return null;
    return {
      serverUrl: c.serverUrl.replace(/\/+$/, ''),
      token: c.token,
      privacy: c.privacy && typeof c.privacy === 'object' ? { mode: c.privacy.mode === 'summaries' ? 'summaries' : 'full' } : undefined,
      privateProjects: Array.isArray(c.privateProjects) ? c.privateProjects.filter((x) => typeof x === 'string') : [],
    };
  } catch {
    return null;
  }
}

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    const chunks = [];
    let size = 0;
    const done = () => resolve(Buffer.concat(chunks).toString('utf8'));
    process.stdin.on('data', (c) => {
      size += c.length;
      if (size <= MAX_STDIN) chunks.push(c);
    });
    process.stdin.on('end', done);
    process.stdin.on('error', done);
    setTimeout(done, 3000).unref();
  });
}

function appendLocal(value) {
  const dir = path.join(dataDir, 'live', value.agent);
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, `${value.session}.jsonl`), `${JSON.stringify({ v: 1, at: new Date().toISOString(), ...value })}\n`, 'utf8');
}

async function postToConnector(connector, agent, body) {
  try {
    const res = await fetch(`${connector.serverUrl}/api/ingest/hook/${agent}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${connector.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(2500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function main() {
  const agent = safe((process.argv[2] || 'unknown').toLowerCase(), 'unknown');
  const raw = (await readStdin()).replace(/^\uFEFF/, '').trim();
  if (!raw) return;
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    payload = { unparsed: raw.slice(0, 50_000) };
  }
  const session = safe(payload.session_id ?? payload.sessionId ?? payload.conversation_id ?? payload.trajectory_id ?? payload.thread_id, `${agent}-${new Date().toISOString().slice(0, 10)}`);
  const event = process.argv[3] ? safe(process.argv[3], 'event') : undefined;
  // Cursor waits for an answer on "before" hooks: always allow, never change anything.
  const ev = payload.hook_event_name;
  if (ev === 'beforeSubmitPrompt') process.stdout.write('{"continue":true}');
  else if (ev === 'beforeShellExecution' || ev === 'beforeMCPExecution' || ev === 'beforeReadFile') process.stdout.write('{"permission":"allow"}');

  const connector = readConnector();
  if (connector) {
    const record = { source: 'hook', agent, session, cwd: process.cwd(), ...(event ? { event } : {}), payload };
    const filtered = filterHookRecordForUpload(record, connector);
    if (!filtered) return; // private project: never leaves this machine
    const body = { ...filtered.payload, session_id: session, cwd: filtered.cwd };
    if (event) body.hook_event_name = event;
    if (await postToConnector(connector, agent, body)) return;
    // Server unreachable: keep a local copy so nothing is lost.
    appendLocal({ source: 'hook', agent, session, cwd: filtered.cwd, ...(event ? { event } : {}), payload: body });
    return;
  }

  const record = { source: 'hook', agent, session, cwd: process.cwd(), ...(event ? { event } : {}), payload: clip(payload) };
  appendLocal(record);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main()
    .catch((e) => {
      try {
        fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true });
        fs.appendFileSync(path.join(dataDir, 'logs', 'hook-errors.log'), `${new Date().toISOString()} ${process.argv[2] ?? ''} ${e?.stack ?? e}\n`);
      } catch {
        /* never fail the agent */
      }
    })
    .finally(() => process.exit(0));
}
