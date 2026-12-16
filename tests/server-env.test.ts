import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { buildEnv, parseArgs } from '../scripts/server-env.mjs';

const script = path.resolve('scripts/server-env.mjs');

describe('self-host server kit', () => {
  it('builds a .env with fresh strong secrets and refuses bad input', () => {
    const a = buildEnv(parseArgs(['--domain', 'AI.Acme.com', '--admin', 'Boss@Acme.com', '--allowed-domains', 'acme.com']));
    const b = buildEnv(parseArgs(['--domain', 'ai.acme.com', '--admin', 'boss@acme.com']));
    const get = (env: string, k: string) => env.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1] ?? '';
    expect(get(a, 'DEVCONTINUITY_DOMAIN')).toBe('ai.acme.com');
    expect(get(a, 'DEVCONTINUITY_ADMIN_EMAILS')).toBe('boss@acme.com');
    expect(get(a, 'DEVCONTINUITY_ALLOWED_DOMAINS')).toBe('acme.com');
    expect(Buffer.from(get(a, 'DEVCONTINUITY_VAULT_KEY'), 'base64')).toHaveLength(32);
    expect(get(a, 'DEVCONTINUITY_API_TOKEN')).toMatch(/^[0-9a-f]{64}$/);
    expect(get(a, 'POSTGRES_PASSWORD')).toMatch(/^[0-9a-f]{48}$/);
    expect(get(a, 'DEVCONTINUITY_VAULT_KEY')).not.toBe(get(b, 'DEVCONTINUITY_VAULT_KEY'));
    expect(a).toContain('https://ai.acme.com/api/auth/oidc/callback');
    expect(() => buildEnv(parseArgs(['--domain', 'https://ai.acme.com', '--admin', 'x@acme.com']))).toThrow(/--domain/);
    expect(() => buildEnv(parseArgs(['--domain', 'ai.acme.com']))).toThrow(/--admin/);
    expect(() => parseArgs(['--bogus'])).toThrow(/Unknown option/);
  });

  it('never overwrites an existing .env (it holds the vault key)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-env-'));
    const out = path.join(dir, '.env');
    execFileSync(process.execPath, [script, '--domain', 'ai.acme.com', '--admin', 'a@acme.com', '--out', out]);
    const first = fs.readFileSync(out, 'utf8');
    expect(() => execFileSync(process.execPath, [script, '--domain', 'ai.acme.com', '--admin', 'a@acme.com', '--out', out], { stdio: 'pipe' })).toThrow();
    expect(fs.readFileSync(out, 'utf8')).toBe(first);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('production compose file wires every service to the generated settings', () => {
    const doc = YAML.parse(fs.readFileSync('docker-compose.prod.yml', 'utf8'), { merge: true });
    expect(Object.keys(doc.services).sort()).toEqual(['caddy', 'db', 'web', 'worker']);
    for (const s of ['web', 'worker']) {
      expect(doc.services[s].env_file).toBe('.env');
      expect(doc.services[s].environment.DEVCONTINUITY_PUBLIC_URL).toBe('https://${DEVCONTINUITY_DOMAIN}');
      expect(doc.services[s].environment.DATABASE_URL).toContain('@db:5432/devcontinuity');
    }
    expect(doc.services.web.ports).toBeUndefined(); // only Caddy is exposed
    expect(doc.services.caddy.ports).toContain('443:443');
    expect(fs.readFileSync('Caddyfile', 'utf8')).toContain('reverse_proxy web:3210');
  });
});
