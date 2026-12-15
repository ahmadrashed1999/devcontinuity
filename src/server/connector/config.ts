import fs from 'node:fs';
import path from 'node:path';
import { dataDir, ensureDir } from '../config';

/** The user's machine-side company connector settings: where to send, with which token, and privacy rules. */
export interface ConnectorConfig {
  version: 1;
  serverUrl: string;
  token: string;
  /** Effective capture mode fetched from the company server when connecting. */
  privacy?: { mode?: 'summaries' | 'full' };
  /** Path globs that must never leave this machine. */
  privateProjects?: string[];
  updatedAt?: string;
}

export const CONNECTOR_FILE = 'connector.json';
const TOKEN_RE = /^[A-Za-z0-9._~+/=-]{20,500}$/;

export function connectorConfigPath(): string {
  return path.join(dataDir(), CONNECTOR_FILE);
}

/** Validates and normalizes the company server URL (https required except localhost for testing). */
export function normalizeServerUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('A server URL is required (for example https://ai.company.com).');
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error('Enter a valid server URL (for example https://ai.company.com).');
  }
  if (u.username || u.password) throw new Error('The server URL must not contain credentials.');
  if (u.search || u.hash) throw new Error('The server URL must not contain a query string or fragment.');
  const host = u.hostname.toLowerCase();
  const local = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('Use https:// for the company server (http:// is only allowed for localhost).');
  const basePath = u.pathname.replace(/\/+$/, '');
  return `${u.origin}${basePath}`;
}

export function validateConnectorToken(token: unknown): string {
  const t = typeof token === 'string' ? token.trim() : '';
  if (!TOKEN_RE.test(t)) throw new Error('Invalid connector token. Create a personal API token in Settings → API tokens.');
  return t;
}

function cleanConfig(raw: unknown): ConnectorConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  try {
    const serverUrl = normalizeServerUrl(o.serverUrl);
    const token = validateConnectorToken(o.token);
    const privacyRaw = o.privacy && typeof o.privacy === 'object' ? (o.privacy as Record<string, unknown>) : {};
    const mode = privacyRaw.mode === 'summaries' || privacyRaw.mode === 'full' ? privacyRaw.mode : undefined;
    const privateProjects = Array.isArray(o.privateProjects) ? o.privateProjects.filter((p): p is string => typeof p === 'string' && p.trim().length > 0 && p.length <= 300).slice(0, 200) : [];
    return { version: 1, serverUrl, token, ...(mode ? { privacy: { mode } } : {}), privateProjects, ...(typeof o.updatedAt === 'string' ? { updatedAt: o.updatedAt } : {}) };
  } catch {
    return null;
  }
}

/** Reads the connector config, or null when the machine is not connected to a company server. */
export function readConnectorConfig(): ConnectorConfig | null {
  try {
    const file = connectorConfigPath();
    if (!fs.existsSync(file)) return null;
    return cleanConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
}

/** Writes connector.json with owner-only permissions (0600; best effort on Windows). */
export function writeConnectorConfig(input: Omit<ConnectorConfig, 'version' | 'updatedAt'>): ConnectorConfig {
  const config = cleanConfig({ ...input, version: 1, updatedAt: new Date().toISOString() });
  if (!config) throw new Error('Invalid connector configuration.');
  const file = path.join(ensureDir(dataDir()), CONNECTOR_FILE);
  fs.writeFileSync(file, `${JSON.stringify({ ...config, updatedAt: new Date().toISOString() }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* Windows does not map POSIX modes */
  }
  return readConnectorConfig() ?? config;
}

export function clearConnectorConfig(): boolean {
  const file = connectorConfigPath();
  try {
    if (!fs.existsSync(file)) return false;
    fs.unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}
