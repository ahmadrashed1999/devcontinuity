import type { NextRequest } from 'next/server';
import { agentLabel } from '../adapters';
import { currentActor } from '../auth/context';
import { serverMode } from '../config';
import { ingestConnectorRecord } from '../connector/ingest';
import { getEffectiveCapturePolicy } from '../connector/policy';
import { assertUploadAllowed } from '../connector/privacy';
import { prisma } from '../db';
import { Features, getFeatures, setFeatures } from '../features';
import { applyConnect, CONNECT_AGENTS, ConnectAgent, connectionStatus, planConnect } from '../live/connect';
import { ingestOtlpLogs, parseOtlpLogs } from '../live/otlp';
import { appendLive, listLiveStreams, normalizeAgentId } from '../live/store';
import type { Route } from './routes';

type Handler = (req: NextRequest, m: string[]) => Promise<Response>;
const json = (data: unknown, status = 200) => Response.json(data, { status });
type Rec = Record<string, unknown>;

const MAX_BODY = 16 * 1024 * 1024;

async function readJson(req: NextRequest): Promise<unknown> {
  const len = Number(req.headers.get('content-length') ?? 0);
  if (len > MAX_BODY) throw Object.assign(new Error('Payload too large.'), { status: 413 });
  const text = await req.text();
  if (text.length > MAX_BODY) throw Object.assign(new Error('Payload too large.'), { status: 413 });
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('Body must be JSON.'), { status: 400 });
  }
}

const sessionOf = (p: Rec) => p.session_id ?? p.sessionId ?? p.conversation_id ?? p.trajectory_id ?? p.thread_id ?? p.session;

async function activeCaptureMode(): Promise<'summaries' | 'full'> {
  const actor = currentActor();
  const policy = await getEffectiveCapturePolicy(actor?.kind === 'user' ? actor.userId : null);
  return policy.effectiveMode;
}

/** OTLP/HTTP accepts logs; traces and metrics are acknowledged and dropped so exporters stay quiet. */
const otlp: Handler = async (req) => {
  if (/protobuf/i.test(req.headers.get('content-type') ?? '')) return json({ error: 'DevContinuity accepts OTLP as JSON. Set OTEL_EXPORTER_OTLP_PROTOCOL=http/json (or otlpProtocol "http" for Gemini CLI).' }, 415);
  const body = (await readJson(req)) as Rec;
  if (Array.isArray(body?.resourceLogs)) {
    if (serverMode()) {
      const parsed = parseOtlpLogs(body);
      const mode = await activeCaptureMode();
      for (const r of parsed.records) assertUploadAllowed(mode, r.payload);
      for (const r of parsed.records) await ingestConnectorRecord(currentActor(), { source: 'otlp', agent: r.agent, session: r.session, cwd: r.cwd, payload: r.payload });
      return json({ partialSuccess: {}, stored: parsed.records.length });
    }
    const r = ingestOtlpLogs(body);
    return json({ partialSuccess: {}, stored: r.stored });
  }
  return json({ partialSuccess: {} });
};

const hook: Handler = async (req, m) => {
  const p = ((await readJson(req)) ?? {}) as Rec;
  const agent = normalizeAgentId(m[0] ?? req.nextUrl.searchParams.get('agent'));
  if (serverMode()) {
    const r = await ingestConnectorRecord(currentActor(), { source: 'hook', agent, session: String(sessionOf(p) ?? ''), cwd: typeof p.cwd === 'string' ? p.cwd : undefined, event: typeof p.hook_event_name === 'string' ? p.hook_event_name : undefined, payload: p });
    return json({ ok: true, sessionId: r.sessionId, events: r.events });
  }
  appendLive({ source: 'hook', agent, session: String(sessionOf(p) ?? ''), cwd: typeof p.cwd === 'string' ? p.cwd : undefined, payload: p });
  return json({ ok: true });
};

/** Generic event API for any tool: { agent, session, kind, text, ... } or { agent, session, events: [...] }. */
const event: Handler = async (req) => {
  const b = ((await readJson(req)) ?? {}) as Rec;
  const agent = normalizeAgentId(b.agent);
  if (agent === 'unknown') return json({ error: 'Pass "agent" (for example "aider" or "my-tool").' }, 400);
  const list = Array.isArray(b.events) ? (b.events as Rec[]) : [b];
  const limited = list.slice(0, 1000);
  if (serverMode()) {
    const mode = await activeCaptureMode();
    for (const e of limited) assertUploadAllowed(mode, e);
    let stored = 0;
    for (const e of limited) {
      const r = await ingestConnectorRecord(currentActor(), {
        source: 'api',
        agent,
        session: String(e.session ?? b.session ?? e.session_id ?? b.session_id ?? ''),
        cwd: typeof (e.cwd ?? b.cwd) === 'string' ? String(e.cwd ?? b.cwd) : undefined,
        event: typeof e.kind === 'string' ? e.kind : undefined,
        payload: e,
      });
      stored = Math.max(stored, 1);
      void r;
    }
    return json({ ok: true, stored: limited.length });
  }
  for (const e of limited) appendLive({ source: 'api', agent, session: String(e.session ?? b.session ?? ''), cwd: typeof (e.cwd ?? b.cwd) === 'string' ? String(e.cwd ?? b.cwd) : undefined, payload: e });
  return json({ ok: true, stored: limited.length });
};

function connectAgent(v: unknown): ConnectAgent {
  if (!CONNECT_AGENTS.includes(v as ConnectAgent)) throw Object.assign(new Error(`agent must be one of: ${CONNECT_AGENTS.join(', ')}`), { status: 400 });
  return v as ConnectAgent;
}

export const liveRoutes: Route[] = [
  ['POST', 'ingest/hook/:agent', hook, { action: 'ingest' }],
  ['POST', 'ingest/event', event, { action: 'ingest' }],
  ['POST', 'ingest/t/:token/hook/:agent', (req, m) => hook(req, m.slice(1)), { action: 'ingest' }],
  ['POST', 'ingest/t/:token/event', event, { action: 'ingest' }],
  ['POST', 'otlp', otlp, { action: 'ingest' }],
  ['POST', 'otlp/v1/logs', otlp, { action: 'ingest' }],
  ['POST', 'otlp/v1/traces', otlp, { action: 'ingest' }],
  ['POST', 'otlp/v1/metrics', otlp, { action: 'ingest' }],
  ['POST', 'otlp/t/:token', otlp, { action: 'ingest' }],
  ['POST', 'otlp/t/:token/v1/logs', otlp, { action: 'ingest' }],
  ['POST', 'otlp/t/:token/v1/traces', otlp, { action: 'ingest' }],
  ['POST', 'otlp/t/:token/v1/metrics', otlp, { action: 'ingest' }],

  // Which agents are connected, and what each one has sent.
  ['GET', 'live/status', async () => {
    const streams = listLiveStreams();
    const byAgent = new Map<string, { sessions: number; bytes: number; last: Date | null }>();
    for (const s of streams) {
      const a = byAgent.get(s.agent) ?? { sessions: 0, bytes: 0, last: null };
      a.sessions++;
      a.bytes += s.size;
      if (!a.last || s.mtime > a.last) a.last = s.mtime;
      byAgent.set(s.agent, a);
    }
    const counts = await prisma().session.groupBy({ by: ['agent'], _count: true, _max: { endedAt: true } });
    return json({
      connections: connectionStatus(),
      liveStreams: [...byAgent.entries()].map(([agent, v]) => ({ agent, label: agentLabel(agent), ...v })),
      sessionsByAgent: counts.map((c) => ({ agent: c.agent, label: agentLabel(c.agent), sessions: c._count, lastActivity: c._max.endedAt })),
    });
  }, { action: 'read' }],
  ['GET', 'features', async () => json(await getFeatures()), { action: 'read' }],
  ['PUT', 'features', async (req) => json(await setFeatures(((await readJson(req)) ?? {}) as Partial<Features>)), { action: 'config' }],
  ['POST', 'live/connect', async (req) => {
    const b = ((await readJson(req)) ?? {}) as Rec;
    const plan = planConnect(connectAgent(b.agent), { telemetry: b.telemetry === true, remove: b.remove === true });
    if (b.apply !== true) return json({ plan: { ...plan, changes: plan.changes.map((c) => ({ file: c.file, description: c.description, exists: c.before != null })) } });
    const res = applyConnect(plan);
    return json({ applied: true, ...res, commands: plan.commands, notes: plan.notes });
  }, { action: 'config' }],
];
