import { readConnectorConfig, type ConnectorConfig } from './config';
import { filterUploadRecord, type CaptureMode, type UploadRecord } from './privacy';

/**
 * Sends one live record (MCP log summary/event, API capture) to the company server from an employee
 * machine. Applies the machine-side privacy filter first (private projects, redaction, summaries).
 * Returns false when the record was dropped by a private project rule.
 */
export async function forwardRecordToServer(record: UploadRecord, config: ConnectorConfig | null = readConnectorConfig(), fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!config) return false;
  const mode: CaptureMode = config.privacy?.mode === 'summaries' ? 'summaries' : 'full';
  const filtered = filterUploadRecord(record, { mode, privateProjects: config.privateProjects ?? [] });
  if (!filtered) return false;
  const res = await fetchImpl(`${config.serverUrl}/api/connector/ingest`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ records: [{ source: filtered.source, agent: filtered.agent, session: filtered.session, cwd: filtered.cwd, event: filtered.event, payload: filtered.payload }] }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Company server refused the upload (${res.status}): ${text.slice(0, 300)}`);
  }
  return true;
}
