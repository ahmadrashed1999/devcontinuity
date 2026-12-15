#!/usr/bin/env node
/**
 * Server mode runs on Postgres; personal mode stays on SQLite. prisma/schema.prisma is the one
 * source of truth: this script writes prisma/postgres/schema.prisma from it (only the provider differs).
 *
 *   node scripts/postgres-schema.mjs          write the Postgres schema
 *   node scripts/postgres-schema.mjs --check  fail if it is out of date (the test suite runs this check)
 *
 * After a model change: run this script, then add a migration to BOTH prisma/migrations (SQLite)
 * and prisma/postgres/migrations (Postgres), e.g. with "prisma migrate diff".
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SOURCE = path.join(root, 'prisma', 'schema.prisma');
export const TARGET = path.join(root, 'prisma', 'postgres', 'schema.prisma');

export function toPostgres(src) {
  const text = src.replace(/\r\n/g, '\n');
  const out = text.replace(/(datasource db \{\s*provider\s*=\s*)"sqlite"/, '$1"postgresql"');
  if (out === text) throw new Error('prisma/schema.prisma has no sqlite datasource to convert.');
  return `// GENERATED from prisma/schema.prisma by scripts/postgres-schema.mjs. Do not edit by hand.\n// Postgres full-text search uses an expression GIN index created in a migration (see db.ts).\n${out}`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const want = toPostgres(fs.readFileSync(SOURCE, 'utf8'));
  const have = fs.existsSync(TARGET) ? fs.readFileSync(TARGET, 'utf8').replace(/\r\n/g, '\n') : '';
  if (process.argv.includes('--check')) {
    if (have !== want) {
      console.error('prisma/postgres/schema.prisma is out of date. Run: node scripts/postgres-schema.mjs');
      process.exit(1);
    }
  } else {
    fs.mkdirSync(path.dirname(TARGET), { recursive: true });
    fs.writeFileSync(TARGET, want);
    console.log(`Wrote ${path.relative(root, TARGET)}`);
  }
}
