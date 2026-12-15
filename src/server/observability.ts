import { serverMode } from './config';
import { redactSecrets } from './security/redact';

/**
 * Structured logs and metrics. One JSON object per line on stdout; ECS sends stdout to CloudWatch
 * Logs. Lines with an "_aws" block use the CloudWatch Embedded Metric Format, so CloudWatch turns
 * them into metrics (namespace DevContinuity) without an SDK or agent. On in server mode, or with
 * DEVCONTINUITY_LOG_FORMAT=json; a personal install stays quiet.
 * Never log bodies, headers, query strings or tokens: only the route pattern and ids.
 */
export function jsonLogs(): boolean {
  return serverMode() || process.env.DEVCONTINUITY_LOG_FORMAT === 'json';
}

const SERVICE = () => process.env.DEVCONTINUITY_SERVICE?.trim() || (process.argv.some((a) => /orchestrator/.test(a)) ? 'worker' : 'web');

type Unit = 'Count' | 'Milliseconds';

/** Builds one log line; `metrics` become CloudWatch metrics with the Service dimension plus `dims`. */
export function logLine(fields: Record<string, unknown>, metrics: Record<string, [number, Unit]> = {}, dims: Record<string, string> = {}): string {
  const line: Record<string, unknown> = { time: new Date().toISOString(), level: 'info', service: SERVICE(), ...fields };
  const names = Object.keys(metrics);
  if (names.length) {
    line._aws = { Timestamp: Date.now(), CloudWatchMetrics: [{ Namespace: 'DevContinuity', Dimensions: [['Service', ...Object.keys(dims)]], Metrics: names.map((n) => ({ Name: n, Unit: metrics[n][1] })) }] };
    line.Service = line.service;
    Object.assign(line, dims);
    for (const n of names) line[n] = metrics[n][0];
  }
  return JSON.stringify(line);
}

function write(line: string) {
  process.stdout.write(`${line}\n`);
}

export interface RequestLog {
  requestId: string;
  method: string;
  /** Route pattern (for example "sessions/:id"), never the real path: paths can carry tokens. */
  route: string;
  status: number;
  durationMs: number;
  userId?: string | null;
  error?: string;
}

export function logRequest(r: RequestLog): void {
  if (!jsonLogs()) return;
  const fields: Record<string, unknown> = { msg: 'request', requestId: r.requestId, method: r.method, route: r.route, status: r.status, durationMs: r.durationMs, userId: r.userId ?? null };
  if (r.status >= 500) fields.level = 'error';
  if (r.error) fields.error = redactSecrets(r.error).slice(0, 1000);
  write(logLine(fields, { Requests: [1, 'Count'], Errors: [r.status >= 500 ? 1 : 0, 'Count'], ClientErrors: [r.status >= 400 && r.status < 500 ? 1 : 0, 'Count'], Duration: [r.durationMs, 'Milliseconds'] }));
}

export function logJob(type: string, status: string, durationMs: number): void {
  if (!jsonLogs()) return;
  write(logLine({ msg: 'job', jobType: type, status, durationMs }, { JobDuration: [durationMs, 'Milliseconds'], JobFailures: [status === 'failed' ? 1 : 0, 'Count'] }, { JobType: type }));
}

export function logQueueDepth(queue: string, depth: number): void {
  if (!jsonLogs()) return;
  write(logLine({ msg: 'queue', queue, depth }, { QueueDepth: [depth, 'Count'] }, { Queue: queue }));
}

/** A request id from the load balancer or caller when it is safe to echo, otherwise a new one. */
export function requestIdFrom(header: string | null): string {
  return header && /^[\w.:=;-]{1,128}$/.test(header) ? header : crypto.randomUUID();
}
