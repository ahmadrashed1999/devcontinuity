import type { NextRequest } from 'next/server';
import { audit } from '../audit';
import { currentActor } from '../auth/context';
import { can } from '../auth/permissions';
import { serverMode } from '../config';
import { ingestConnectorRecord } from '../connector/ingest';
import { getCompanyCapturePolicy, getEffectiveCapturePolicy, setCompanyCapturePolicy, setUserCapturePreference } from '../connector/policy';
import { assertUploadAllowed } from '../connector/privacy';
import type { Route } from './routes';

const json = (data: unknown, status = 200) => Response.json(data, { status });
const MAX_CONNECTOR_BODY = 16 * 1024 * 1024;

async function body(req: NextRequest): Promise<Record<string, unknown>> {
  const len = Number(req.headers.get('content-length') ?? 0);
  if (len > MAX_CONNECTOR_BODY) throw Object.assign(new Error('Payload too large.'), { status: 413 });
  const text = await req.text();
  if (text.length > MAX_CONNECTOR_BODY) throw Object.assign(new Error('Payload too large.'), { status: 413 });
  if (!text.trim()) return {};
  try {
    const b = JSON.parse(text);
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
  } catch {
    throw Object.assign(new Error('Body must be JSON.'), { status: 400 });
  }
}

function needServer() {
  if (!serverMode()) throw Object.assign(new Error('This is only available in server mode.'), { status: 400 });
}

export const connectorRoutes: Route[] = [
  // Any signed-in user: their effective capture policy (company policy wins over their preference).
  ['GET', 'connector/policy', async () => {
    if (!serverMode()) return json({ mode: 'personal', companyMode: 'full', userMode: null, effectiveMode: 'full', canManage: true });
    const actor = currentActor();
    const policy = await getEffectiveCapturePolicy(actor?.kind === 'user' ? actor.userId : null);
    return json({
      mode: 'server',
      ...policy,
      canManage: can(actor, 'config'),
      ...(actor?.kind === 'user' ? { user: { id: actor.userId, email: actor.email, name: actor.name } } : {}),
      ...(actor?.tokenKind ? { tokenKind: actor.tokenKind } : {}),
    });
  }, { action: 'read' }],

  ['PUT', 'connector/preferences', async (req) => {
    needServer();
    const actor = currentActor();
    if (!actor || actor.kind !== 'user' || !actor.userId) throw Object.assign(new Error('Sign in as a person to change your capture preference.'), { status: 400 });
    const b = await body(req);
    const policy = await setUserCapturePreference(actor.userId, b.mode);
    await audit('owner', 'connector.preferences', actor.userId, { userMode: policy.userMode });
    return json(policy);
  }, { action: 'tokens' }],

  ['GET', 'connector/company-policy', async () => {
    needServer();
    return json(await getCompanyCapturePolicy());
  }, { action: 'config' }],

  ['PUT', 'connector/company-policy', async (req) => {
    needServer();
    const b = await body(req);
    const policy = await setCompanyCapturePolicy(b.mode);
    await audit('owner', 'connector.company-policy', null, policy);
    return json(policy);
  }, { action: 'config' }],

  // Batch ingest endpoint used by connectors (same storage and policy checks as /api/ingest/*).
  ['POST', 'connector/ingest', async (req) => {
    needServer();
    const b = await body(req);
    const records = Array.isArray(b.records) ? (b.records as Record<string, unknown>[]) : [];
    if (!records.length) throw Object.assign(new Error('Send a non-empty records list.'), { status: 400 });
    if (records.length > 1000) throw Object.assign(new Error('At most 1000 records per request.'), { status: 400 });
    const actor = currentActor();
    if (!actor) throw Object.assign(new Error('Unauthorized.'), { status: 401 });
    const mode = (await getEffectiveCapturePolicy(actor.kind === 'user' ? actor.userId : null)).effectiveMode;
    for (const r of records) assertUploadAllowed(mode, r?.payload);
    const sessions: string[] = [];
    let events = 0;
    for (const r of records) {
      const result = await ingestConnectorRecord(actor, {
        source: r.source === 'hook' || r.source === 'otlp' || r.source === 'mcp' ? r.source : 'api',
        agent: r.agent,
        session: r.session ?? r.sessionId,
        cwd: r.cwd,
        event: typeof r.event === 'string' ? r.event : undefined,
        payload: r.payload ?? r,
      });
      if (!sessions.includes(result.sessionId)) sessions.push(result.sessionId);
      events += result.events;
    }
    return json({ ok: true, stored: records.length, events, sessions });
  }, { action: 'ingest' }],
];
