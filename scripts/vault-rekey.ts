#!/usr/bin/env node
/**
 * Rotates the vault key (server mode): re-encrypts every stored secret from the old key to the new
 * one. Keys come from the environment, never the command line:
 *   DEVCONTINUITY_VAULT_KEY_OLD  the key in use now (base64, 32 bytes)
 *   DEVCONTINUITY_VAULT_KEY_NEW  the replacement (base64, 32 bytes; `openssl rand -base64 32`)
 * Stop every web and worker copy first, then put the new key in DEVCONTINUITY_VAULT_KEY and start
 * them again. See docs/RUNBOOK.md.
 */
import './_env';
import { serverMode } from '../src/server/config';
import { disconnectDb, ensureDb } from '../src/server/db';
import { rekeyVault } from '../src/server/security/vault';

async function main() {
  if (!serverMode()) throw new Error('vault:rekey is for server mode. A personal install keeps its key protected by Windows for your account.');
  const key = (name: string) => {
    const v = process.env[name]?.trim();
    if (!v) throw new Error(`Set ${name} (base64, 32 bytes).`);
    return Buffer.from(v, 'base64');
  };
  await ensureDb();
  const n = await rekeyVault(key('DEVCONTINUITY_VAULT_KEY_OLD'), key('DEVCONTINUITY_VAULT_KEY_NEW'));
  console.log(`Re-encrypted ${n} secret(s). Now set DEVCONTINUITY_VAULT_KEY to the new key and start the service again.`);
  await disconnectDb();
}

main().catch(async (e) => {
  console.error((e as Error).message);
  await disconnectDb().catch(() => undefined);
  process.exit(1);
});
