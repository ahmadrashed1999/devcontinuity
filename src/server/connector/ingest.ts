import { MAX_EVENT_TEXT } from '../config';
import { ftsIndexSession, prisma } from '../db';
import { resolveProject } from '../import/projects';
import { clipDeep, normalizeAgentId, safeId, type LiveRecord, type LiveSource } from '../live/store';
import { normalizeLive, type LiveOp } from '../live/normalize';
import { redactSecrets } from '../security/redact';
import type { Actor } from '../auth/context';
import { getEffectiveCapturePolicy } from './policy';
import { assertUploadAllowed, redactUpload } from './privacy';

export interface IngestRecordInput {
  source: LiveSource;
  agent: unknown;
  session: unknown;
  cwd?: unknown;
  event?: string;
  at?: string;
  payload: unknown;
}

export interface IngestResult {
  sessionId: string;
  sessionKey: string;
  events: number;
}

function clipText(v: string): string {
  const t = redactSecrets(v);
  return t.length > MAX_EVENT_TEXT ? `${t.slice(0, MAX_EVENT_TEXT)}…[clipped]` : t;
}

function outputText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v === undefined || v === null) return '';
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

interface EventRow {
  seq: number;
  kind: string;
  role: string | null;
  text: string | null;
  toolName: string | null;
  isError: boolean;
  filePath: string | null;
  command: string | null;
  model: string | null;
  timestamp: Date | null;
  meta: string | null;
}

function eventsFromOps(ops: LiveOp[], timestamp: Date | undefined, startSeq: number): { rows: EventRow[]; summary?: string; title?: string; endState?: string } {
  const rows: EventRow[] = [];
  let seq = startSeq;
  let summary: string | undefined;
  let title: string | undefined;
  let endState: string | undefined;
  const push = (row: Omit<EventRow, 'seq' | 'timestamp'>) => rows.push({ seq: seq++, timestamp: timestamp ?? new Date(), ...row });
  for (const op of ops) {
    switch (op.op) {
      case 'prompt':
        push({ kind: 'user_message', role: 'user', text: clipText(op.text), toolName: null, isError: false, filePath: null, command: null, model: null, meta: null });
        break;
      case 'assistant':
        push({ kind: 'assistant_message', role: 'assistant', text: clipText(op.text), toolName: null, isError: false, filePath: null, command: null, model: op.model ?? null, meta: null });
        break;
      case 'thinking':
        push({ kind: 'thinking', role: 'assistant', text: clipText(op.text), toolName: null, isError: false, filePath: null, command: null, model: null, meta: null });
        break;
      case 'tool_call':
        push({ kind: 'tool_call', role: 'assistant', text: op.input !== undefined ? clipText(outputText(op.input)) : op.name, toolName: op.name, isError: false, filePath: op.filePath ?? null, command: op.command ?? null, model: null, meta: null });
        break;
      case 'tool_result':
        push({ kind: 'tool_result', role: 'tool', text: clipText(outputText(op.output)), toolName: op.name ?? null, isError: op.isError, filePath: op.filePath ?? null, command: op.command ?? null, model: null, meta: null });
        break;
      case 'error':
        push({ kind: 'error', role: null, text: clipText(op.text), toolName: null, isError: true, filePath: null, command: null, model: null, meta: null });
        break;
      case 'summary':
        summary = redactSecrets(op.text).slice(0, 4000);
        title = op.title;
        push({ kind: 'summary', role: null, text: clipText(op.text), toolName: null, isError: false, filePath: null, command: null, model: null, meta: op.filesChanged || op.nextSteps || op.status ? JSON.stringify({ status: op.status, filesChanged: op.filesChanged, nextSteps: op.nextSteps }) : null });
        break;
      case 'usage':
        push({ kind: 'meta', role: null, text: null, toolName: null, isError: false, filePath: null, command: null, model: op.model ?? null, meta: JSON.stringify({ usage: op }) });
        break;
      case 'turn_end':
        endState = op.isError ? 'api_error' : 'completed_turn';
        push({ kind: 'meta', role: null, text: op.reason ?? null, toolName: null, isError: op.isError === true, filePath: null, command: null, model: null, meta: JSON.stringify({ turn_end: true, interrupted: op.interrupted === true }) });
        break;
      case 'meta':
        push({ kind: 'meta', role: null, text: op.text ? clipText(op.text) : null, toolName: op.name === 'meta' ? null : op.name, isError: false, filePath: null, command: null, model: null, meta: JSON.stringify({ event: op.name }) });
        break;
    }
  }
  return { rows, summary, title, endState };
}

/**
 * Server-side ingest of what a company connector sends. Attributes the session to the token's user,
 * enforces the company capture policy (summaries-only refuses raw transcripts), redacts secrets again
 * on the server, stores sessions/events/summaries in Postgres and indexes them for search.
 */
export async function ingestConnectorRecord(actor: Actor | undefined, input: IngestRecordInput): Promise<IngestResult> {
  if (!actor) throw Object.assign(new Error('Unauthorized.'), { status: 401 });
  const userId = actor.kind === 'user' ? actor.userId ?? null : null;
  const policy = await getEffectiveCapturePolicy(userId);
  const rawPayload = input.payload && typeof input.payload === 'object' && !Array.isArray(input.payload) ? (input.payload as Record<string, unknown>) : { value: input.payload };
  assertUploadAllowed(policy.effectiveMode, rawPayload);
  const payload = redactUpload(clipDeep(rawPayload)) as Record<string, unknown>;
  const agent = normalizeAgentId(input.agent);
  const sessionIdRaw = safeId(input.session, `${agent}-${new Date().toISOString().slice(0, 10)}`);
  const sourceKey = `connector:${userId ?? actor.label}:${agent}:${sessionIdRaw}`;
  const cwd = typeof input.cwd === 'string' && input.cwd ? redactSecrets(input.cwd) : typeof payload.cwd === 'string' ? redactSecrets(payload.cwd) : undefined;
  const timestamp = new Date(typeof payload.timestamp === 'string' || typeof payload.timestamp === 'number' ? payload.timestamp : input.at ?? Date.now());
  const eventTs = Number.isNaN(timestamp.getTime()) ? new Date() : timestamp;

  let projectId: string | null = null;
  if (cwd) {
    try {
      projectId = (await resolveProject(cwd))?.projectId ?? null;
    } catch {
      projectId = null;
    }
  }

  let summary: string | undefined;
  let title: string | undefined;
  let endState: string | undefined;
  let rows: EventRow[] = [];
  if (payload.summarized === true) {
    summary = redactSecrets(String(payload.summary ?? '')).slice(0, 4000) || 'Summary';
    title = typeof payload.title === 'string' ? redactSecrets(payload.title).slice(0, 200) : undefined;
    rows = [
      {
        seq: 0,
        kind: 'summary',
        role: null,
        text: clipText(summary),
        toolName: typeof payload.tool === 'string' ? payload.tool.slice(0, 120) : null,
        isError: payload.isError === true,
        filePath: typeof payload.file === 'string' ? redactSecrets(payload.file).slice(0, 500) : null,
        command: null,
        model: typeof payload.model === 'string' ? payload.model.slice(0, 120) : null,
        timestamp: eventTs,
        meta: JSON.stringify({ summarized: true, kind: payload.kind, status: payload.status, filesChanged: payload.filesChanged, nextSteps: payload.nextSteps, usage: payload.usage }),
      },
    ];
  } else {
    const live: LiveRecord = {
      v: 1,
      at: eventTs.toISOString(),
      source: input.source,
      agent,
      session: sessionIdRaw,
      ...(cwd ? { cwd } : {}),
      ...(input.event ? { event: input.event } : {}),
      payload,
    };
    const norm = normalizeLive(live);
    const mapped = eventsFromOps(norm.ops, norm.timestamp ?? eventTs, 1);
    rows = mapped.rows;
    summary = mapped.summary;
    title = norm.title ?? mapped.title;
    endState = mapped.endState;
    if (!rows.length) {
      rows = [{ seq: 0, kind: 'meta', role: null, text: clipText(norm.event || input.source), toolName: null, isError: false, filePath: null, command: null, model: norm.model ?? null, timestamp: eventTs, meta: null }];
    }
  }

  const db = prisma();
  return db.$transaction(async (tx) => {
    let session = await tx.session.findUnique({ where: { sourceKey } });
    if (!session) {
      const firstTitle = title ?? summary?.split('\n')[0]?.slice(0, 120) ?? payload.summary?.toString().split('\n')[0]?.slice(0, 120) ?? `${agent} ${sessionIdRaw}`;
      session = await tx.session.create({
        data: {
          agent,
          externalId: sessionIdRaw,
          projectId,
          title: firstTitle.slice(0, 200),
          cwd: cwd ?? null,
          startedAt: eventTs,
          endedAt: eventTs,
          endState: endState ?? 'unknown',
          sourcePath: `connector://${agent}/${sessionIdRaw}`,
          sourceKey,
          userId,
          summary: summary ?? null,
        },
      });
    } else {
      if (projectId && !session.projectId) await tx.session.update({ where: { id: session.id }, data: { projectId } });
      if (cwd && !session.cwd) await tx.session.update({ where: { id: session.id }, data: { cwd } });
    }
    const last = await tx.event.aggregate({ where: { sessionId: session.id }, _max: { seq: true } });
    const start = (last._max.seq ?? 0) + 1;
    const insertRows = rows.map((r, i) => ({
      sessionId: session!.id,
      seq: start + i,
      kind: r.kind,
      role: r.role,
      text: r.text,
      toolName: r.toolName,
      isError: r.isError,
      filePath: r.filePath,
      command: r.command,
      model: r.model,
      timestamp: r.timestamp,
      meta: r.meta,
    }));
    if (insertRows.length) await tx.event.createMany({ data: insertRows });
    const userMessages = insertRows.filter((r) => r.kind === 'user_message');
    const assistantMessages = insertRows.filter((r) => r.kind === 'assistant_message');
    const toolCalls = insertRows.filter((r) => r.kind === 'tool_call');
    const toolErrors = insertRows.filter((r) => r.kind === 'tool_result' && r.isError);
    const lastUser = userMessages.length ? userMessages[userMessages.length - 1].text : undefined;
    const lastAssistant = assistantMessages.length ? assistantMessages[assistantMessages.length - 1].text : undefined;
    await tx.session.update({
      where: { id: session.id },
      data: {
        endedAt: eventTs,
        eventCount: { increment: insertRows.length },
        userMessageCount: { increment: userMessages.length },
        assistantMessageCount: { increment: assistantMessages.length },
        toolCallCount: { increment: toolCalls.length },
        toolErrorCount: { increment: toolErrors.length },
        ...(lastUser ? { firstUserPrompt: session.firstUserPrompt ?? lastUser.slice(0, 4000), lastUserPrompt: lastUser.slice(0, 4000) } : {}),
        ...(lastAssistant ? { lastAssistantText: lastAssistant.slice(0, 4000) } : {}),
        ...(summary ? { summary: summary.slice(0, 8000) } : {}),
        ...(title && (!session.title || session.title === `${agent} ${sessionIdRaw}`) ? { title: title.slice(0, 200) } : {}),
        ...(endState ? { endState } : {}),
      },
    });
    if (projectId) await tx.project.update({ where: { id: projectId }, data: { lastActivityAt: eventTs } }).catch(() => undefined);
    return { sessionId: session.id, sessionKey: sourceKey, events: insertRows.length };
  }).then(async (result) => {
    await ftsIndexSession(result.sessionId);
    return result;
  });
}
