#!/usr/bin/env node
/**
 * Runs tests/postgres.test.ts against a real Postgres, then puts the SQLite client back.
 *
 *   DEVCONTINUITY_TEST_PG_URL=postgresql://user:pass@localhost:5432/postgres npm run test:postgres
 *
 * The test creates its own temporary database on that server (the user needs CREATEDB) and drops it.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!process.env.DEVCONTINUITY_TEST_PG_URL) {
  console.error('Set DEVCONTINUITY_TEST_PG_URL to a Postgres server URL (a user allowed to create databases).');
  process.exit(1);
}
const prisma = path.join(root, 'node_modules', 'prisma', 'build', 'index.js');
const run = (cmd, args) => spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: false }).status ?? 1;
let status = run(process.execPath, [prisma, 'generate', '--schema', 'prisma/postgres/schema.prisma']);
try {
  if (status === 0) status = run(process.execPath, [path.join(root, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'tests/postgres.test.ts']);
} finally {
  if (run(process.execPath, [prisma, 'generate']) !== 0) {
    console.error('Could not restore the SQLite Prisma client. Run "npx prisma generate".');
    status = 1;
  }
}
process.exit(status);
