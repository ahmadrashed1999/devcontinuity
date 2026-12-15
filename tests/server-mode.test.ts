import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Server-mode building blocks that run on SQLite too: worker claims (no task runs twice),
 * schedule claims, the generated Postgres schema, and the Postgres query helpers.
 * The same code against a real Postgres is covered by tests/postgres.test.ts (npm run test:postgres).
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-server-'));
process.env.DEVCONTINUITY_DATA_DIR = path.join(tmp, 'data');
fs.mkdirSync(process.env.DEVCONTINUITY_DATA_DIR, { recursive: true });
const dbFile = path.join(process.env.DEVCONTINUITY_DATA_DIR, 'devcontinuity.db');

beforeAll(async () => {
  execSync('npx prisma migrate deploy', { env: { ...process.env, DATABASE_URL: `file:${dbFile.replace(/\\/g, '/')}` }, stdio: 'ignore' });
  const { ensureDb } = await import('@/server/db');
  await ensureDb();
}, 180_000);

afterAll(async () => {
  const { disconnectDb } = await import('@/server/db');
  await disconnectDb();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

describe('worker claims', () => {
  it('gives a queued work item to exactly one worker and requeues it when the lease expires', async () => {
    const { prisma } = await import('@/server/db');
    const { claimWorkItem, recoverExpiredClaims } = await import('@/modules/org/server/engine');
    const item = await prisma().workItem.create({ data: { title: 'Write the brief', status: 'queued' } });
    const results = await Promise.all(['w1', 'w2', 'w3'].map((w) => claimWorkItem(item.id, w)));
    expect(results.filter(Boolean)).toHaveLength(1);
    const winner = (await prisma().workItem.findUniqueOrThrow({ where: { id: item.id } })).claimedBy;
    expect(['w1', 'w2', 'w3']).toContain(winner);

    // The winner starts it, then stops renewing (its process died).
    await prisma().workItem.update({ where: { id: item.id }, data: { status: 'running', claimedUntil: new Date(Date.now() - 1000) } });
    const run = await prisma().run.create({ data: { workItemId: item.id, purpose: 'work', executor: 'api' } });
    expect(await recoverExpiredClaims()).toBe(1);
    const back = await prisma().workItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(back.status).toBe('queued');
    expect(back.claimedBy).toBeNull();
    expect((await prisma().run.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('cancelled');
    expect(await claimWorkItem(item.id, 'w9')).toBe(true);
  });

  it('leaves live leases and other states alone', async () => {
    const { prisma } = await import('@/server/db');
    const { claimWorkItem, recoverExpiredClaims } = await import('@/modules/org/server/engine');
    const live = await prisma().workItem.create({ data: { title: 'Live', status: 'running', claimedBy: 'w1', claimedUntil: new Date(Date.now() + 60_000) } });
    const waiting = await prisma().workItem.create({ data: { title: 'Owner review', status: 'owner_review', claimedUntil: new Date(Date.now() - 60_000) } });
    expect(await recoverExpiredClaims()).toBe(0);
    expect((await prisma().workItem.findUniqueOrThrow({ where: { id: live.id } })).status).toBe('running');
    expect((await prisma().workItem.findUniqueOrThrow({ where: { id: waiting.id } })).status).toBe('owner_review');
    expect(await claimWorkItem(live.id, 'w2')).toBe(false);
  });

  it('lets one worker plan an order', async () => {
    const { prisma } = await import('@/server/db');
    const { claimOrder } = await import('@/modules/org/server/engine');
    const order = await prisma().order.create({ data: { title: 'Plan', instruction: 'Plan something small.' } });
    const results = await Promise.all(['a', 'b'].map((w) => claimOrder(order.id, w)));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('runs a due schedule once even when two workers tick together', async () => {
    const { prisma } = await import('@/server/db');
    const { schedulerTick } = await import('@/server/scheduler');
    await prisma().schedule.create({ data: { name: 'Brief', action: 'no_such_action', timing: JSON.stringify({ every: 'day', at: '08:00' }), nextRunAt: new Date(Date.now() - 1000) } });
    const logs: string[] = [];
    await Promise.all([schedulerTick((m) => logs.push(m)), schedulerTick((m) => logs.push(m))]);
    expect(logs.filter((l) => l.startsWith('schedule: Brief'))).toHaveLength(1);
  });
});

describe('Postgres helpers', () => {
  it('keeps prisma/postgres/schema.prisma generated from prisma/schema.prisma', () => {
    execFileSync(process.execPath, ['scripts/postgres-schema.mjs', '--check'], { stdio: 'pipe' });
  });

  it('builds a tsquery that user input cannot break out of', async () => {
    const { toTsQuery } = await import('@/server/search');
    expect(toTsQuery('hello world')).toBe(`'hello':* & 'world':*`);
    expect(toTsQuery(`it's a | !(trap) & 'x':*`)).toBe(`'it':* & 's':* & 'a':* & 'trap':* & 'x':*`);
    expect(toTsQuery('  ')).toBe('');
    expect(toTsQuery('مرحبا بالعالم')).toBe(`'مرحبا':* & 'بالعالم':*`);
  });

  it('makes every contains filter case-insensitive', async () => {
    const { insensitiveContains } = await import('@/server/db');
    const where: Record<string, unknown> = { OR: [{ title: { contains: 'a' } }, { body: { contains: 'b', mode: 'default' } }], at: { gte: new Date(0) } };
    insensitiveContains(where);
    expect(where).toEqual({ OR: [{ title: { contains: 'a', mode: 'insensitive' } }, { body: { contains: 'b', mode: 'default' } }], at: { gte: new Date(0) } });
  });
});
