import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * Phase 5: humans and agents together — human seats and the engine wait, the inbox, mentions,
 * presence, Slack/Teams/email outbound notifications (mocked HTTP/SMTP) and cursor pagination.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-p5-'));
process.env.DEVCONTINUITY_DATA_DIR = path.join(tmp, 'data');
fs.mkdirSync(process.env.DEVCONTINUITY_DATA_DIR, { recursive: true });
const dbFile = path.join(process.env.DEVCONTINUITY_DATA_DIR, 'devcontinuity.db');

beforeAll(async () => {
  execSync('npx prisma migrate deploy', { env: { ...process.env, DATABASE_URL: `file:${dbFile.replace(/\\/g, '/')}` }, stdio: 'ignore' });
  // Create the SQLite client and validate the schema before switching the request guards to server mode.
  const { ensureDb, setSetting } = await import('@/server/db');
  await ensureDb();
  await setSetting('features', { aiOrg: true });
  vi.stubEnv('DEVCONTINUITY_MODE', 'server');
  vi.stubEnv('DEVCONTINUITY_API_TOKEN', 'd'.repeat(64));
  vi.stubEnv('DEVCONTINUITY_VAULT_KEY', Buffer.alloc(32, 7).toString('base64'));
}, 180_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  const { disconnectDb } = await import('@/server/db');
  await disconnectDb();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

let n = 0;
const uniq = (p: string) => `${p}-${++n}-${Date.now().toString(36)}`;
const email = (p = 'user') => `${uniq(p)}@example.com`;
const roleKey = () => `p5_${++n}_${Date.now().toString(36)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(method: string, p: string, token?: string, body?: unknown) {
  const { NextRequest } = await import('next/server');
  const { dispatch } = await import('@/app/api/[...path]/route');
  return dispatch(
    method,
    new NextRequest(`http://localhost/api/${p}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    { params: Promise.resolve({ path: p.split('?')[0].split('/') }) },
  );
}

const breakglass = () => 'd'.repeat(64);

describe('pagination', () => {
  it('builds cursor pages, clamps limits and rejects unsafe cursors', async () => {
    const { pageOf, pageQuery, paginateArray } = await import('@/server/pagination');
    const q = pageQuery('?limit=2&cursor=abc_1', 50, 200);
    expect(q).toMatchObject({ limit: 2, cursor: 'abc_1', take: 3, skip: 1, cursorArg: { id: 'abc_1' } });
    expect(pageQuery('?limit=9999', 50, 200).limit).toBe(200);
    expect(pageQuery('?limit=0', 50, 200).limit).toBe(50);
    expect(pageQuery('?limit=-5', 50, 200).limit).toBe(50);
    expect(pageQuery('?cursor=bad%20cursor', 50, 200).cursor).toBeUndefined();
    const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(pageOf(rows, 2)).toEqual({ rows: [{ id: 'a' }, { id: 'b' }], nextCursor: 'b' });
    expect(pageOf(rows.slice(0, 2), 2)).toEqual({ rows: [{ id: 'a' }, { id: 'b' }], nextCursor: null });
    expect(paginateArray(rows, { limit: 2, cursor: 'a' })).toEqual({ rows: [{ id: 'b' }, { id: 'c' }], nextCursor: null });
  });

  it('pages the tasks list API with a stable cursor', async () => {
    const { prisma } = await import('@/server/db');
    const base = Date.now();
    await prisma().task.createMany({
      data: [
        { title: 'Paginated A', occurredAt: new Date(base - 3000) },
        { title: 'Paginated B', occurredAt: new Date(base - 2000) },
        { title: 'Paginated C', occurredAt: new Date(base - 1000) },
      ],
    });
    const first = await call('GET', 'tasks?limit=2&q=Paginated', breakglass());
    expect(first.status).toBe(200);
    const p1 = (await first.json()) as { total: number; rows: { id: string; title: string }[]; nextCursor: string | null };
    expect(p1.total).toBe(3);
    expect(p1.rows.map((r) => r.title)).toEqual(['Paginated C', 'Paginated B']);
    expect(p1.nextCursor).toBe(p1.rows[1].id);
    const second = await call('GET', `tasks?limit=2&q=Paginated&cursor=${p1.nextCursor}`, breakglass());
    const p2 = (await second.json()) as { total: number; rows: { id: string; title: string }[]; nextCursor: string | null };
    expect(p2.rows.map((r) => r.title)).toEqual(['Paginated A']);
    expect(p2.nextCursor).toBeNull();
  });
});

describe('presence', () => {
  it('marks people online within the timeout window and away otherwise', async () => {
    const { presenceOf, presenceForUsers, presenceTimeoutMs } = await import('@/server/presence');
    const { inviteUser } = await import('@/server/auth/people');
    const { prisma } = await import('@/server/db');
    vi.stubEnv('DEVCONTINUITY_PRESENCE_TIMEOUT_MS', '1000');
    try {
      expect(presenceTimeoutMs()).toBe(1000);
      const now = Date.now();
      expect(presenceOf(new Date(now - 500), now)).toBe('online');
      expect(presenceOf(new Date(now - 5000), now)).toBe('away');
      expect(presenceOf(null, now)).toBe('away');
      const online = await inviteUser({ email: email('online') });
      const away = await inviteUser({ email: email('away') });
      await prisma().user.update({ where: { id: online.id }, data: { lastSeenAt: new Date(now - 200) } });
      await prisma().user.update({ where: { id: away.id }, data: { lastSeenAt: new Date(now - 10_000) } });
      const map = await presenceForUsers([online.id, away.id, 'missing']);
      expect(map.get(online.id)).toBe('online');
      expect(map.get(away.id)).toBe('away');
      expect(map.has('missing')).toBe(false);
    } finally {
      vi.stubEnv('DEVCONTINUITY_PRESENCE_TIMEOUT_MS', '');
    }
  });
});

describe('human seats, engine wait and inbox', () => {
  it('waits for a human worker, routes the result to a human reviewer, and sends it to the owner', async () => {
    const { prisma, getSetting, setSetting } = await import('@/server/db');
    const { inviteUser } = await import('@/server/auth/people');
    const { createApiToken } = await import('@/server/auth/tokens');
    const { getInbox, getInboxCounts } = await import('@/server/inbox');
    const { tick } = await import('@/modules/org/server/engine');
    await setSetting('killSwitch', false);
    const dept = await prisma().department.create({ data: { key: uniq('p5dept'), name: 'Together', nameAr: 'معًا' } });
    const workerUser = await inviteUser({ email: email('writer'), name: 'Widad Writer', memberships: [{ departmentId: dept.id, level: 'member' }] });
    const reviewerUser = await inviteUser({ email: email('reviewer'), name: 'Rami Reviewer', memberships: [{ departmentId: dept.id, level: 'manager' }] });
    const outsider = await inviteUser({ email: email('outsider'), name: 'Omar Outsider', memberships: [{ departmentId: null, level: 'viewer' }] });
    const headRole = await prisma().role.create({ data: { key: roleKey(), departmentId: dept.id, title: 'Reviewer', titleAr: 'مراجع', level: 'head', kind: 'human', userId: reviewerUser.id, instructions: 'Review.' } });
    const workerRole = await prisma().role.create({ data: { key: roleKey(), departmentId: dept.id, title: 'Writer', titleAr: 'كاتب', level: 'worker', kind: 'human', userId: workerUser.id, instructions: 'Write.' } });
    const item = await prisma().workItem.create({ data: { title: 'Write the launch brief', description: 'One page', kind: 'task', type: 'document', status: 'queued', departmentId: dept.id, roleKey: workerRole.key } });

    await tick();
    let waiting = await prisma().workItem.findUniqueOrThrow({ where: { id: item.id } });
    for (let i = 0; i < 40 && waiting.status !== 'waiting_human'; i++) {
      await sleep(25);
      waiting = await prisma().workItem.findUniqueOrThrow({ where: { id: item.id } });
    }
    expect(waiting.status).toBe('waiting_human');
    expect(waiting.assigneeUserId).toBe(workerUser.id);
    expect(waiting.claimedBy).toBeNull();
    expect(JSON.parse(waiting.evidence ?? '{}')).toMatchObject({ humanStage: 'work' });

    const workerActor = { kind: 'user' as const, isAdmin: false, label: workerUser.email, userId: workerUser.id, email: workerUser.email, memberships: [{ departmentId: dept.id, level: 'member' }] };
    const reviewerActor = { kind: 'user' as const, isAdmin: false, label: reviewerUser.email, userId: reviewerUser.id, email: reviewerUser.email, memberships: [{ departmentId: dept.id, level: 'manager' }] };
    const workerInbox = await getInbox(workerActor);
    expect(workerInbox.counts.tasks).toBe(1);
    expect(workerInbox.counts.reviews).toBe(0);
    expect(workerInbox.tasks.rows.map((r) => r.id)).toContain(item.id);
    expect((await getInbox(reviewerActor)).counts.reviews).toBe(0);

    const workerToken = await createApiToken(workerUser.id, { name: 'inbox', kind: 'user' });
    const reviewerToken = await createApiToken(reviewerUser.id, { name: 'inbox', kind: 'user' });
    const outsiderToken = await createApiToken(outsider.id, { name: 'inbox', kind: 'user' });
    const inboxRes = await call('GET', 'inbox', workerToken.token);
    expect(inboxRes.status).toBe(200);
    const inboxJson = (await inboxRes.json()) as { counts: { tasks: number; reviews: number }; tasks: { rows: { id: string }[] } };
    expect(inboxJson.counts.tasks).toBe(1);
    expect(inboxJson.tasks.rows[0].id).toBe(item.id);
    const outsiderInbox = (await (await call('GET', 'inbox', outsiderToken.token)).json()) as { counts: { total: number } };
    expect(outsiderInbox.counts.total).toBe(0);

    // Only the assignee/admin may submit; the result is required and secret redaction stays on.
    expect((await call('POST', `inbox/tasks/${item.id}/result`, outsiderToken.token, { result: 'Hijack' })).status).toBe(403);
    expect((await call('POST', `inbox/tasks/${item.id}/result`, workerToken.token, { result: '   ' })).status).toBe(400);
    const secret = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
    const submitted = await call('POST', `inbox/tasks/${item.id}/result`, workerToken.token, { action: 'submit', result: `Launch brief draft ${secret}` });
    expect(submitted.status).toBe(200);
    const afterSubmit = await prisma().workItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(afterSubmit.status).toBe('waiting_human');
    expect(afterSubmit.assigneeUserId).toBe(reviewerUser.id);
    expect(afterSubmit.result).toContain('[REDACTED:anthropic-key]');
    expect(afterSubmit.result).not.toContain(secret);
    expect(JSON.parse(afterSubmit.evidence ?? '{}')).toMatchObject({ humanStage: 'review', work: { executor: 'human' } });
    expect((await getInboxCounts(workerUser.id)).tasks).toBe(0);
    expect((await getInboxCounts(reviewerUser.id)).reviews).toBe(1);

    // Reviewer approval continues QA/security/owner review; the decision goes to the human head, not the worker.
    const approved = await call('POST', `inbox/tasks/${item.id}/result`, reviewerToken.token, { action: 'approve', comment: 'Looks ready' });
    expect(approved.status).toBe(200);
    const afterApprove = await prisma().workItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(afterApprove.status).toBe('owner_review');
    expect(afterApprove.assigneeUserId).toBeNull();
    const decision = await prisma().decisionRequest.findFirstOrThrow({ where: { workItemId: item.id, status: 'pending' } });
    expect(decision.assigneeUserId).toBe(reviewerUser.id);
    expect(decision.kind).toBe('artifact');
    expect((await getInboxCounts(reviewerUser.id)).reviews).toBe(0);
    expect((await getInboxCounts(reviewerUser.id)).decisions).toBe(1);
    const reviewerInbox = await getInbox(reviewerActor);
    expect(reviewerInbox.decisions.rows.map((d) => d.id)).toContain(decision.id);
    expect(await getSetting('killSwitch', false)).toBe(false);

    // Requesting changes returns the task to the queue with the reviewer feedback.
    const reviewItem = await prisma().workItem.create({
      data: {
        title: 'Review another draft',
        kind: 'task',
        type: 'document',
        status: 'waiting_human',
        departmentId: dept.id,
        roleKey: workerRole.key,
        assigneeUserId: reviewerUser.id,
        result: 'Draft two',
        evidence: JSON.stringify({ humanStage: 'review', work: { status: 'done', summary: 'Draft two', executor: 'human' } }),
      },
    });
    expect((await call('POST', `inbox/tasks/${reviewItem.id}/result`, reviewerToken.token, { action: 'request_changes' })).status).toBe(400);
    const changes = await call('POST', `inbox/tasks/${reviewItem.id}/result`, reviewerToken.token, { action: 'request_changes', comment: 'Add numbers' });
    expect(changes.status).toBe(200);
    const reworked = await prisma().workItem.findUniqueOrThrow({ where: { id: reviewItem.id } });
    expect(reworked.status).toBe('queued');
    expect(reworked.assigneeUserId).toBeNull();
    expect(reworked.attempts).toBe(0);
    expect(JSON.parse(reworked.evidence ?? '{}').feedback.join('\n')).toContain('Reviewer: Add numbers');
    expect(headRole.kind).toBe('human');
  });
});

describe('mentions and shared chat threads', () => {
  it('finds people by @mention, redacts snippets, tracks read state and lets a human reply in their seat thread', async () => {
    const { prisma } = await import('@/server/db');
    const { inviteUser } = await import('@/server/auth/people');
    const { createApiToken } = await import('@/server/auth/tokens');
    const { mentionTokens, resolveMentionedUsers, recordMentions } = await import('@/server/mentions');
    const { getInbox } = await import('@/server/inbox');
    const dept = await prisma().department.create({ data: { key: uniq('chatdept'), name: 'Chat', nameAr: 'دردشة' } });
    const seatUser = await inviteUser({ email: email('seat'), name: 'Lina Seat', memberships: [{ departmentId: dept.id, level: 'member' }] });
    const sender = await inviteUser({ email: email('sender'), name: 'Sami Sender', memberships: [{ departmentId: dept.id, level: 'member' }] });
    const other = await inviteUser({ email: email('other'), name: 'Huda Other', memberships: [{ departmentId: dept.id, level: 'member' }] });
    const seatRole = await prisma().role.create({ data: { key: roleKey(), departmentId: dept.id, title: 'Designer', titleAr: 'مصمم', level: 'worker', kind: 'human', userId: seatUser.id, instructions: 'Design.' } });

    expect(mentionTokens(`Hi @${sender.email} and @lina-seat, ping @Sami`)).toEqual([sender.email, 'lina-seat', 'sami']);
    const resolved = await resolveMentionedUsers(`@${sender.email} @lina-seat @huda-other`, seatUser.id);
    expect(resolved.map((u) => u.id).sort()).toEqual([sender.id, other.id].sort());

    const secret = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
    const created = await recordMentions({ text: `@${sender.email} please check ${secret}`, authorUserId: seatUser.id });
    expect(created).toEqual([sender.id]);
    const mention = await prisma().inboxMention.findFirstOrThrow({ where: { userId: sender.id } });
    expect(mention.snippet).not.toContain(secret);
    expect(mention.snippet).toContain('[REDACTED:anthropic-key]');

    const senderActor = { kind: 'user' as const, isAdmin: false, label: sender.email, userId: sender.id, email: sender.email, memberships: [{ departmentId: dept.id, level: 'member' }] };
    const senderInbox = await getInbox(senderActor);
    expect(senderInbox.counts.mentions).toBe(1);
    expect(senderInbox.mentions.rows[0].readAt).toBeNull();
    const senderToken = await createApiToken(sender.id, { name: 'mentions', kind: 'user' });
    expect((await call('POST', `inbox/mentions/${mention.id}/read`, senderToken.token)).status).toBe(200);
    expect((await prisma().inboxMention.findUniqueOrThrow({ where: { id: mention.id } })).readAt).not.toBeNull();

    // Someone writes to the human seat: the message lands in the shared thread and her inbox.
    const senderToken2 = senderToken.token;
    const seatToken = (await createApiToken(seatUser.id, { name: 'seat', kind: 'user' })).token;
    const ask = await call('POST', `office/${seatRole.key}/chat`, senderToken2, { message: 'Can you review the banner?' });
    expect(ask.status).toBe(200);
    const thread = await prisma().chatThread.findFirstOrThrow({ where: { roleKey: seatRole.key } });
    const firstMessage = await prisma().chatMessage.findFirstOrThrow({ where: { threadId: thread.id } });
    expect(firstMessage.role).toBe('user');
    expect(firstMessage.authorUserId).toBe(sender.id);
    expect((await prisma().inboxMention.count({ where: { userId: seatUser.id } }))).toBe(1);

    // The person filling the human seat replies on the human side of the same thread.
    const reply = await call('POST', `office/${seatRole.key}/chat`, seatToken, { message: 'Yes, sending notes now.' });
    expect(reply.status).toBe(200);
    const messages = await prisma().chatMessage.findMany({ where: { threadId: thread.id }, orderBy: { createdAt: 'asc' } });
    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({ role: 'assistant', model: 'human', authorUserId: seatUser.id, content: 'Yes, sending notes now.' });
    const detail = await (await call('GET', `office/${seatRole.key}`, senderToken2)).json() as { role: { kind: string; user: { id: string } | null }; chat: { messages: { authorName: string | null; authorUserId: string | null }[] } };
    expect(detail.role.kind).toBe('human');
    expect(detail.role.user?.id).toBe(seatUser.id);
    expect(detail.chat.messages.map((m) => m.authorName)).toEqual(['Sami Sender', 'Lina Seat']);
  });
});

describe('notifications to Slack, Teams and email', () => {
  it('validates webhooks, stores them encrypted, queues redacted payloads and retries failures', async () => {
    const { prisma } = await import('@/server/db');
    const { inviteUser } = await import('@/server/auth/people');
    const { createApiToken } = await import('@/server/auth/tokens');
    const { getNotifyChannels, setCompanyNotify, setUserNotify, validateWebhookUrl, enqueueNotification, processOutboundNotifications, OUTBOUND_MAX_ATTEMPTS } = await import('@/server/notify/outbound');
    const { getSecret } = await import('@/server/security/vault');
    const { notify } = await import('@/server/audit');

    expect(validateWebhookUrl('https://hooks.slack.com/services/T000/B000/XXXX')).toMatch(/^https:\/\/hooks\.slack\.com\//);
    expect(() => validateWebhookUrl('http://hooks.slack.com/x')).toThrow(/https/);
    expect(() => validateWebhookUrl('https://user:pass@hooks.slack.com/x')).toThrow(/credentials/);
    expect(() => validateWebhookUrl('not a url')).toThrow(/valid webhook/);
    expect(() => validateWebhookUrl('')).toThrow(/required/);

    const slackUrl = 'https://hooks.slack.com/services/T111/B222/secret-path-token';
    const teamsUrl = 'https://outlook.office.com/webhook/teams-secret-token';
    const company = await setCompanyNotify({ slackUrl, teamsUrl });
    expect(company.company).toMatchObject({ slack: true, teams: true, slackConfigured: true, teamsConfigured: true });
    const cipher = await prisma().secret.findUniqueOrThrow({ where: { name: 'notify:company:slack' } });
    expect(cipher.cipher).not.toContain(slackUrl);
    expect(await getSecret('notify:company:slack')).toBe(slackUrl);
    const channelsJson = await (await call('GET', 'notify/channels', breakglass())).json();
    expect(JSON.stringify(channelsJson)).not.toContain('secret-path-token');
    expect(channelsJson.company).toMatchObject({ slack: true, teams: true, canManage: true });

    const recipient = await inviteUser({ email: email('notify'), name: 'Nora Notify', memberships: [{ departmentId: null, level: 'member' }] });
    vi.stubEnv('DEVCONTINUITY_SMTP_HOST', 'smtp.example.com');
    vi.stubEnv('DEVCONTINUITY_SMTP_FROM', 'noreply@example.com');
    try {
      await expect(setUserNotify(recipient.id, { slackUrl: 'http://bad' })).rejects.toMatchObject({ status: 400 });
      const mine = await setUserNotify(recipient.id, { email: true });
      expect(mine.user.email).toBe(true);
      expect(mine.user.emailAvailable).toBe(true);
      expect((await getNotifyChannels(recipient.id, false)).user).toMatchObject({ email: true, slack: false });

      const token = (await createApiToken(recipient.id, { name: 'notify', kind: 'user' })).token;
      const putMine = await call('PUT', 'notify/me', token, { slackUrl, teamsUrl, email: true });
      expect(putMine.status).toBe(200);
      const putMineJson = await putMine.json();
      expect(JSON.stringify(putMineJson)).not.toContain('secret-path-token');

      await prisma().outboundNotification.deleteMany({});
      const secret = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
      await notify('warning', 'A task is waiting for you', `Review the brief with ${secret}`, '/inbox');
      const rows = await prisma().outboundNotification.findMany({ orderBy: { createdAt: 'asc' } });
      const companyRows = rows.filter((r) => r.recipient === 'company');
      expect(companyRows.map((r) => r.channel).sort()).toEqual(['slack', 'teams']);
      const userRows = rows.filter((r) => r.recipient === recipient.id);
      expect(userRows.map((r) => r.channel).sort()).toEqual(['email', 'slack', 'teams']);
      for (const r of rows) {
        expect(r.payload).not.toContain(secret);
        expect(r.payload).toContain('[REDACTED:anthropic-key]');
        expect(r.payload).not.toContain('secret-path-token');
        expect(r.status).toBe('pending');
      }

      const calls: { url: string; body: Record<string, unknown> }[] = [];
      let failFirstSlack = true;
      const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        calls.push({ url: u, body });
        if (u === slackUrl && failFirstSlack) {
          failFirstSlack = false;
          return new Response('server error', { status: 500 });
        }
        return new Response('ok', { status: 200 });
      }) as typeof fetch;
      const sentEmails: { to: string; subject: string; text: string }[] = [];
      const sendEmail = async (m: { to: string; subject: string; text: string }) => {
        sentEmails.push(m);
      };
      const now = new Date(Date.now() + 1000);
      const first = await processOutboundNotifications({ fetchImpl, sendEmail, now, retryBaseMs: 1000 });
      expect(first.sent).toBe(4);
      expect(first.retried).toBe(1);
      expect(first.failed).toBe(0);
      const retriedRow = await prisma().outboundNotification.findFirstOrThrow({ where: { channel: 'slack', recipient: 'company' } });
      expect(retriedRow.status).toBe('pending');
      expect(retriedRow.attempts).toBe(1);
      expect(retriedRow.nextAttemptAt.getTime()).toBeGreaterThan(now.getTime());
      expect(retriedRow.lastError).toContain('HTTP 500');
      expect(retriedRow.lastError).not.toContain('secret-path-token');
      const slackCall = calls.find((c) => c.url === slackUrl)!;
      expect(String(slackCall.body.text)).toContain('A task is waiting for you');
      expect(String(slackCall.body.text)).not.toContain(secret);
      const teamsCall = calls.find((c) => c.url === teamsUrl)!;
      expect(teamsCall.body).toMatchObject({ '@type': 'MessageCard', title: 'A task is waiting for you' });
      expect(sentEmails).toHaveLength(1);
      expect(sentEmails[0].to).toBe(recipient.email);
      expect(sentEmails[0].subject).toBe('A task is waiting for you');
      expect(sentEmails[0].text).not.toContain(secret);
      expect(sentEmails[0].text).not.toContain('secret-path-token');

      const second = await processOutboundNotifications({ fetchImpl, sendEmail, now: new Date(now.getTime() + 60_000), retryBaseMs: 1000 });
      expect(second.sent).toBe(1);
      expect((await prisma().outboundNotification.findFirstOrThrow({ where: { channel: 'slack', recipient: 'company' } })).status).toBe('sent');

      // Permanent failure stops after the maximum attempts and never leaks the URL.
      const failRow = await prisma().outboundNotification.create({ data: { channel: 'slack', recipient: 'company', payload: JSON.stringify({ title: 'Fail' }) } });
      const failFetch = (async () => new Response('nope', { status: 503 })) as unknown as typeof fetch;
      for (let i = 0; i < OUTBOUND_MAX_ATTEMPTS; i++) {
        await processOutboundNotifications({ fetchImpl: failFetch, sendEmail, now: new Date(Date.now() + (i + 1) * 10_000_000), retryBaseMs: 1 });
      }
      const failed = await prisma().outboundNotification.findUniqueOrThrow({ where: { id: failRow.id } });
      expect(failed.status).toBe('failed');
      expect(failed.attempts).toBe(OUTBOUND_MAX_ATTEMPTS);
      expect(failed.lastError).not.toContain('secret-path-token');

      const cleared = await call('PUT', 'notify/company', breakglass(), { slackUrl: '' });
      expect(cleared.status).toBe(200);
      expect((await getNotifyChannels(null, true)).company).toMatchObject({ slack: false, slackConfigured: false });
      expect(await enqueueNotification({ level: 'info', title: 'No channels' })).toBeGreaterThanOrEqual(0);
    } finally {
      vi.stubEnv('DEVCONTINUITY_SMTP_HOST', '');
      vi.stubEnv('DEVCONTINUITY_SMTP_FROM', '');
    }
  });
});
