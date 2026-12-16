#!/usr/bin/env node
/**
 * Writes the .env file for docker-compose.prod.yml with strong random secrets.
 *
 *   node scripts/server-env.mjs --domain ai.yourcompany.com --admin you@yourcompany.com [--admin other@…]
 *        [--allowed-domains yourcompany.com] [--out .env]
 *
 * Never overwrites an existing file: a new vault key would make the stored AI keys unreadable.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** @typedef {{ domain?: string, admins: string[], allowedDomains?: string, out?: string, help?: boolean }} Args */

/** @param {string[]} argv @returns {Args} */
export function parseArgs(argv) {
  /** @type {Args} */
  const out = { admins: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === '--domain') { out.domain = v; i++; }
    else if (a === '--admin') { out.admins.push(v); i++; }
    else if (a === '--allowed-domains') { out.allowedDomains = v; i++; }
    else if (a === '--out') { out.out = v; i++; }
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  return out;
}

const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const EMAIL_RE = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

/** @param {Args} args @param {(n: number) => Buffer} [random] */
export function buildEnv({ domain, admins, allowedDomains }, random = crypto.randomBytes) {
  if (!domain || !DOMAIN_RE.test(domain)) throw new Error('Give the public host name with --domain, for example --domain ai.yourcompany.com (no https://, no path).');
  if (!admins.length || admins.some((e) => !EMAIL_RE.test(e ?? ''))) throw new Error('Give at least one admin email with --admin you@yourcompany.com.');
  if (allowedDomains && !allowedDomains.split(',').every((d) => DOMAIN_RE.test(d.trim()))) throw new Error('--allowed-domains takes comma-separated email domains, for example yourcompany.com.');
  return `# DevContinuity company server. Written by scripts/server-env.mjs. Keep this file secret and backed up:
# losing DEVCONTINUITY_VAULT_KEY makes the stored AI provider keys unreadable.

DEVCONTINUITY_DOMAIN=${domain.toLowerCase()}
POSTGRES_PASSWORD=${random(24).toString('hex')}
DEVCONTINUITY_API_TOKEN=${random(32).toString('hex')}
DEVCONTINUITY_VAULT_KEY=${random(32).toString('base64')}

# People: these emails become company admins on first sign-in.
DEVCONTINUITY_ADMIN_EMAILS=${admins.map((e) => e.toLowerCase()).join(',')}
# Anyone with an email at these domains gets an account on first sign-in (others need an invite).
DEVCONTINUITY_ALLOWED_DOMAINS=${allowedDomains ?? ''}

# Sign-in: set up at least one of the two blocks below, then restart (docker compose ... up -d).
# 1) Email sign-in links, through any SMTP service (Microsoft 365, Google Workspace, SES, Mailgun…).
DEVCONTINUITY_SMTP_HOST=
DEVCONTINUITY_SMTP_PORT=587
DEVCONTINUITY_SMTP_USER=
DEVCONTINUITY_SMTP_PASS=
DEVCONTINUITY_SMTP_FROM=
# 2) Single sign-on with OpenID Connect (Entra ID, Okta, Google Workspace, Keycloak…).
#    Redirect URI to register with your identity provider: https://${domain.toLowerCase()}/api/auth/oidc/callback
DEVCONTINUITY_OIDC_ISSUER=
DEVCONTINUITY_OIDC_CLIENT_ID=
DEVCONTINUITY_OIDC_CLIENT_SECRET=
# Entra ID only (single-tenant issuer): it sends no email_verified claim.
DEVCONTINUITY_OIDC_EMAIL_TRUSTED=
`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log('Usage: node scripts/server-env.mjs --domain ai.yourcompany.com --admin you@yourcompany.com [--allowed-domains yourcompany.com] [--out .env]');
      process.exit(0);
    }
    const file = path.resolve(args.out ?? '.env');
    if (fs.existsSync(file)) throw new Error(`${file} already exists. It holds this server's secrets; edit it instead of replacing it.`);
    fs.writeFileSync(file, buildEnv(args), { mode: 0o600 });
    console.log(`Wrote ${file}.
Next:
  1. Fill in the SMTP or single sign-on lines in it.
  2. docker compose -f docker-compose.prod.yml up -d --build
  3. Open https://${args.domain} and sign in as ${args.admins[0]}.`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
