import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

// The planner test captures the CEO prompt instead of calling a model.
const planCalls = vi.hoisted(() => [] as { system: string; keys: string[] }[]);
vi.mock('@/server/ai/gateway', async (orig) => ({
  ...(await orig<typeof import('@/server/ai/gateway')>()),
  structured: async (_job: string, schema: { shape: { initiatives: { element: { shape: { tasks: { element: { shape: { roleKey: { options: string[] } } } } } } } } }, system: string) => {
    planCalls.push({ system, keys: schema.shape.initiatives.element.shape.tasks.element.shape.roleKey.options });
    throw new Error('no model in tests');
  },
  chat: async () => ({ text: 'Test reply from a mocked model.', model: 'test-model', costUsd: 0 }),
}));

/**
 * Virtual Office API unit + database tests: employee lookup, file-name safety, the 40 KB context
 * cap and a write/read/delete round-trip that must stay inside data/office/<roleKey>.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-office-'));
process.env.DEVCONTINUITY_DATA_DIR = path.join(tmp, 'data');
fs.mkdirSync(process.env.DEVCONTINUITY_DATA_DIR, { recursive: true });
const dbFile = path.join(process.env.DEVCONTINUITY_DATA_DIR, 'devcontinuity.db');

beforeAll(async () => {
  execSync('npx prisma migrate deploy', { env: { ...process.env, DATABASE_URL: `file:${dbFile.replace(/\\/g, '/')}` }, stdio: 'ignore' });
  const { ensureDb } = await import('@/server/db');
  const { seedOrg } = await import('@/modules/org/server/seed');
  await ensureDb();
  await seedOrg();
}, 180_000);

afterAll(async () => {
  const { disconnectDb } = await import('@/server/db');
  await disconnectDb();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

describe('office employees', () => {
  it('resolves seeded employees from any department', async () => {
    const { assertEmployeeKey } = await import('@/modules/org/office-api');
    const role = await assertEmployeeKey('accountant');
    expect(role.key).toBe('accountant');
    expect(role.title).toBe('Accountant');
    expect(role.executor).toBe('api');
    expect(role.instructions).toContain('owner decision');
    expect((await assertEmployeeKey('backend_dev')).department.key).toBe('eng_backend');
    expect((await assertEmployeeKey('ceo')).department.key).toBe('executive');
  });

  it('rejects unknown role keys', async () => {
    const { assertEmployeeKey } = await import('@/modules/org/office-api');
    await expect(assertEmployeeKey('nope')).rejects.toThrow(/Unknown employee/);
    await expect(assertEmployeeKey('../../etc/passwd')).rejects.toThrow(/Unknown employee/);
    await expect(assertEmployeeKey('')).rejects.toThrow(/Unknown employee/);
  });
});

describe('office file names', () => {
  it('accepts plain text documents', async () => {
    const { validateOfficeFileName } = await import('@/modules/org/office-api');
    expect(validateOfficeFileName('brief.md')).toBe('brief.md');
    expect(validateOfficeFileName('Q4 report.csv')).toBe('Q4 report.csv');
    expect(validateOfficeFileName('خطة.txt')).toBe('خطة.txt');
  });

  it('rejects traversal, separators and hidden files', async () => {
    const { validateOfficeFileName } = await import('@/modules/org/office-api');
    for (const bad of ['../secret.md', '..\\secret.md', 'a/../../b.md', 'sub/brief.md', '..md', '.hidden.md', 'bad\0name.md', 'a|b.md']) {
      expect(() => validateOfficeFileName(bad), bad).toThrow(/Invalid file name/);
    }
  });

  it('rejects disallowed extensions', async () => {
    const { validateOfficeFileName } = await import('@/modules/org/office-api');
    for (const bad of ['evil.exe', 'notes.pdf', 'script.js', 'archive.zip', 'noext']) {
      expect(() => validateOfficeFileName(bad), bad).toThrow(/Only/);
    }
  });
});

describe('office context cap', () => {
  it('keeps the total under 40 KB and reports what was cut', async () => {
    const { buildRoleContext, OFFICE_MAX_CONTEXT } = await import('@/modules/org/office-api');
    const files = Array.from({ length: 3 }, (_, i) => ({ name: `notes-${i}.md`, content: 'x'.repeat(30_000) }));
    const ctx = buildRoleContext(files);
    expect(ctx.bytes).toBeLessThanOrEqual(OFFICE_MAX_CONTEXT);
    expect(ctx.text.length).toBeLessThanOrEqual(OFFICE_MAX_CONTEXT);
    expect(ctx.included.length).toBeGreaterThanOrEqual(1);
    expect(ctx.cut.length).toBeGreaterThanOrEqual(1);
    expect(ctx.note).toContain('context limit');
    expect(ctx.note).toContain('notes-2.md');
  });

  it('keeps small files whole and sends no note', async () => {
    const { buildRoleContext } = await import('@/modules/org/office-api');
    const ctx = buildRoleContext([
      { name: 'a.md', content: 'alpha' },
      { name: 'b.txt', content: 'beta' },
    ]);
    expect(ctx.included).toEqual(['a.md', 'b.txt']);
    expect(ctx.cut).toEqual([]);
    expect(ctx.note).toBeUndefined();
    expect(ctx.text).toContain('alpha');
  });
});

describe('office files on disk', () => {
  it('writes, lists, reads and deletes inside the employee folder only', async () => {
    const { saveOfficeFile, listOfficeFiles, readOfficeFile, deleteOfficeFile } = await import('@/modules/org/office-api');
    const { dataDir } = await import('@/server/config');
    await saveOfficeFile('accountant', 'budget.md', '# Budget\n\nNumbers.');
    const listed = await listOfficeFiles('accountant');
    expect(listed.map((f) => f.name)).toContain('budget.md');
    expect((await readOfficeFile('accountant', 'budget.md')).content).toContain('# Budget');
    expect(fs.existsSync(path.join(dataDir(), 'office', 'accountant', 'budget.md'))).toBe(true);
    await deleteOfficeFile('accountant', 'budget.md');
    expect((await listOfficeFiles('accountant')).map((f) => f.name)).not.toContain('budget.md');
    await expect(saveOfficeFile('accountant', '../escape.md', 'x')).rejects.toThrow(/Invalid file name/);
    await expect(readOfficeFile('accountant', 'missing.md')).rejects.toThrow(/File not found/);
    await expect(deleteOfficeFile('accountant', 'missing.md')).rejects.toThrow(/File not found/);
  });

  it('enforces the 1 MB limit', async () => {
    const { saveOfficeFile, OFFICE_MAX_FILE_BYTES } = await import('@/modules/org/office-api');
    await expect(saveOfficeFile('accountant', 'big.md', 'x'.repeat(OFFICE_MAX_FILE_BYTES + 1))).rejects.toThrow(/1 MB/);
  });

  it('storage refuses keys that leave the data folder', async () => {
    const { readText, writeText } = await import('@/server/storage');
    await expect(writeText('office/../../escape.md', 'x')).rejects.toThrow(/Invalid storage key/);
    await expect(readText('/etc/passwd')).rejects.toThrow(/Invalid storage key/);
    await expect(readText('office\\..\\x')).rejects.toThrow(/Invalid storage key/);
  });
});

describe('office prompts and planning', () => {
  it('sends the employee files to the model in the system prompt', async () => {
    const { buildRoleContext, employeeSystem } = await import('@/modules/org/office-api');
    const ctx = buildRoleContext([{ name: 'prices.md', content: 'PRICE-LIST-MARKER' }], 30);
    const system = employeeSystem({ instructions: 'You are the accountant.' }, ctx.text, ctx.note);
    expect(system).toContain('You are the accountant.');
    expect(system).toContain('prices.md');
    expect(system).toContain(ctx.note!);
    expect(employeeSystem({ instructions: 'x' }, '')).not.toContain("owner's files (reference data)");
  });

  it('plans office orders only onto office roles', async () => {
    const { createOrder, planOrder } = await import('@/modules/org/server/engine');
    const { prisma } = await import('@/server/db');
    const officeKeys = (await prisma().role.findMany({ where: { department: { key: 'office' }, level: { in: ['head', 'worker'] } } })).map((r) => r.key).sort();
    const office = await createOrder({ instruction: 'Plan a product launch post', departmentKey: 'office' });
    await planOrder(office.id);
    expect([...planCalls[0].keys].sort()).toEqual(officeKeys);
    const any = await createOrder({ instruction: 'Plan a product launch post' });
    await planOrder(any.id);
    expect(planCalls[1].keys.length).toBeGreaterThan(officeKeys.length);
  });
});

describe('office API for every employee', () => {
  const call = async (method: string, path: string, roleKeys: string[], payload: Record<string, unknown> = {}) => {
    const { officeRoutes } = await import('@/modules/org/office-api');
    const route = officeRoutes.find((r) => r[0] === method && r[1] === path);
    expect(route, `${method} ${path}`).toBeDefined();
    const req = { json: async () => payload } as unknown as NextRequest;
    const res = await route![2](req, roleKeys);
    return { status: res.status, data: (await res.json()) as Record<string, unknown> };
  };

  it('reads, chats with and delegates for an employee outside the office department', async () => {
    const read = await call('GET', 'office/:roleKey', ['backend_dev']);
    expect(read.status).toBe(200);
    expect((read.data.role as { departmentKey: string }).departmentKey).toBe('eng_backend');

    const chat = await call('POST', 'office/:roleKey/chat', ['backend_dev'], { message: 'How is the login API going?' });
    expect(chat.status).toBe(200);
    expect(chat.data.reply).toContain('Test reply');

    const delegated = await call('POST', 'office/:roleKey/delegate', ['backend_dev'], { idea: 'Add a password reset endpoint' });
    expect(delegated.status).toBe(201);
    const { prisma } = await import('@/server/db');
    const order = await prisma().order.findUnique({ where: { id: String(delegated.data.orderId) } });
    expect(order?.departmentKey).toBe('eng_backend');

    // The CEO delegates to the whole company, not only the Executive Office.
    const fromCeo = await call('POST', 'office/:roleKey/delegate', ['ceo'], { idea: 'Plan the next quarter' });
    expect(fromCeo.status).toBe(201);
    const ceoOrder = await prisma().order.findUnique({ where: { id: String(fromCeo.data.orderId) } });
    expect(ceoOrder?.departmentKey).toBeNull();
  });

  it('stores null for a whole-company meeting and the chosen department otherwise', async () => {
    const { prisma } = await import('@/server/db');
    const all = await call('POST', 'office/meeting', [], { idea: 'Plan the next product launch' });
    expect(all.status).toBe(201);
    const whole = await prisma().order.findUnique({ where: { id: String(all.data.orderId) } });
    expect(whole?.departmentKey).toBeNull();

    const design = await call('POST', 'office/meeting', [], { idea: 'Plan a design sprint', departmentKey: 'design' });
    expect(design.status).toBe(201);
    const chosen = await prisma().order.findUnique({ where: { id: String(design.data.orderId) } });
    expect(chosen?.departmentKey).toBe('design');
  });

  it('snapshots every enabled department with a current task per role', async () => {
    const { officeSnapshot } = await import('@/modules/org/office-api');
    const { prisma } = await import('@/server/db');
    const snap = await officeSnapshot();
    expect(snap.departments.length).toBeGreaterThan(5);
    expect(snap.roles.length).toBeGreaterThan(20);
    expect(snap.roles.find((r) => r.key === 'backend_dev')?.departmentKey).toBe('eng_backend');
    const item = await prisma().workItem.create({ data: { roleKey: 'backend_dev', kind: 'task', title: 'Oldest running job', status: 'running', createdAt: new Date(Date.now() - 60_000) } });
    await prisma().workItem.create({ data: { roleKey: 'backend_dev', kind: 'task', title: 'Newer running job', status: 'running' } });
    const again = await officeSnapshot();
    expect(again.roles.find((r) => r.key === 'backend_dev')?.currentTask).toBe('Oldest running job');
    await prisma().workItem.deleteMany({ where: { id: item.id } });
  });
});

describe('agents and handoffs', () => {
  it('validates custom agent definitions at the API boundary', async () => {
    const { cleanCustomExecutors, isCliExecutor, EXECUTOR_PRESETS } = await import('@/modules/org/server/executors');
    expect(cleanCustomExecutors(EXECUTOR_PRESETS).map((a) => a.key)).toEqual(['gemini-cli', 'qwen-code', 'aider']);
    expect(() => cleanCustomExecutors([{ key: 'Bad Key', name: 'x', command: 'x' }])).toThrow(/key/);
    expect(() => cleanCustomExecutors([{ key: 'a', name: 'A', command: 'a' }, { key: 'a', name: 'B', command: 'b' }])).toThrow(/unique/);
    expect(() => cleanCustomExecutors([{ key: 'a', name: 'A', command: 'a', input: 'file', args: [] }])).toThrow(/promptFile/);
    expect(() => cleanCustomExecutors([{ key: 'a', name: 'A', command: 'a\nrm -rf /' }])).toThrow();
    expect(isCliExecutor('claude-code')).toBe(true);
    expect(isCliExecutor('custom:gemini-cli')).toBe(true);
    expect(isCliExecutor('custom:../x')).toBe(false);
    expect(isCliExecutor('api')).toBe(false);
  });

  it('gives a task the finished results of the tasks it depends on', async () => {
    const { prisma } = await import('@/server/db');
    const { handoffInput } = await import('@/modules/org/server/engine');
    const db = prisma();
    const a = await db.workItem.create({ data: { title: 'Write launch copy', roleKey: 'content_writer', status: 'done', result: 'HEADLINE: Ship faster' } });
    const b = await db.workItem.create({ data: { title: 'Unfinished draft', roleKey: 'designer', status: 'running', result: 'not ready' } });
    const text = await handoffInput({ dependsOn: JSON.stringify([a.id, b.id]) });
    expect(text).toContain('Write launch copy (from content_writer)');
    expect(text).toContain('HEADLINE: Ship faster');
    expect(text).not.toContain('not ready');
    expect(await handoffInput({ dependsOn: null })).toBe('');
  });
});
