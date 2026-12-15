import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { audit } from './audit';
import { currentActor } from './auth/context';
import { dataPath, ensureDir } from './config';
import { prisma } from './db';
import { deleteSessionFully } from './retention';
import { createZip, type ZipSource } from './zip';

const notFound = () => Object.assign(new Error('Person not found.'), { status: 404 });
const json = (v: unknown) => JSON.stringify(v, null, 2);

/**
 * Everything DevContinuity holds about one person, as a ZIP: profile, memberships, token and sign-in
 * metadata (never token hashes), their sessions with every event, Ask threads, inbox, seats, assigned
 * work and the audit trail of their own actions.
 */
export async function exportUserData(userId: string): Promise<{ fileName: string; bytes: Buffer }> {
  const db = prisma();
  const user = await db.user.findUnique({ where: { id: userId }, include: { memberships: { include: { department: { select: { key: true, name: true } } } } } });
  if (!user) throw notFound();
  const [tokens, signIns, sessions, threads, mentions, seats, workItems, decisions, auditTrail] = await Promise.all([
    db.apiToken.findMany({ where: { userId }, select: { id: true, name: true, kind: true, last4: true, createdAt: true, lastUsedAt: true, expiresAt: true, revokedAt: true } }),
    db.userSession.findMany({ where: { userId }, select: { createdAt: true, lastUsedAt: true, expiresAt: true, userAgent: true } }),
    db.session.findMany({ where: { userId }, orderBy: { startedAt: 'asc' } }),
    db.chatThread.findMany({ where: { userId }, include: { messages: { orderBy: { createdAt: 'asc' } } } }),
    db.inboxMention.findMany({ where: { userId } }),
    db.role.findMany({ where: { userId }, select: { id: true, key: true, title: true, departmentId: true } }),
    db.workItem.findMany({ where: { assigneeUserId: userId }, select: { id: true, title: true, status: true, createdAt: true } }),
    db.decisionRequest.findMany({ where: { assigneeUserId: userId }, select: { id: true, question: true, status: true, answer: true, createdAt: true } }),
    db.auditEvent.findMany({ where: { actorUserId: userId }, orderBy: { at: 'asc' } }),
  ]);
  const sources: ZipSource[] = [
    { name: 'README.txt', content: `DevContinuity data export for ${user.email}\nCreated ${new Date().toISOString()}\n\nuser.json: profile, memberships, API tokens (metadata only) and sign-in sessions.\nsessions.json and events/<session id>.jsonl: agent sessions sent from this person's machines.\nask-threads.json, inbox.json, seats.json, work.json, decisions.json, audit.json: the rest.\n` },
    { name: 'user.json', content: json({ user, apiTokens: tokens, signIns }) },
    { name: 'sessions.json', content: json(sessions) },
    { name: 'ask-threads.json', content: json(threads) },
    { name: 'inbox.json', content: json(mentions) },
    { name: 'seats.json', content: json(seats) },
    { name: 'work.json', content: json(workItems) },
    { name: 'decisions.json', content: json(decisions) },
    { name: 'audit.json', content: json(auditTrail) },
  ];
  for (const s of sessions) {
    const events = await db.event.findMany({ where: { sessionId: s.id }, orderBy: { seq: 'asc' } });
    sources.push({ name: `events/${s.id}.jsonl`, content: events.map((e) => JSON.stringify(e)).join('\n') });
  }
  const tmp = path.join(ensureDir(dataPath('tmp')), `user-export-${crypto.randomBytes(8).toString('hex')}.zip`);
  try {
    await createZip(tmp, sources);
    const bytes = fs.readFileSync(tmp);
    await audit('owner', 'people.data_exported', userId, { sessions: sessions.length, bytes: bytes.length });
    return { fileName: `devcontinuity-user-${user.id}.zip`, bytes };
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Deletes a person and everything that is about them. Shared work stays but loses the link to them
 * (their seat becomes unassigned, their messages in shared threads lose the author). The audit trail
 * is kept as it is, and one audit record of the deletion (without their email) is always kept.
 */
export async function deleteUserData(userId: string): Promise<Record<string, number>> {
  const db = prisma();
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, isAdmin: true, status: true } });
  if (!user) throw notFound();
  if (currentActor()?.userId === userId) throw Object.assign(new Error('You cannot delete your own account. Ask another admin.'), { status: 400 });
  if (user.isAdmin && user.status === 'active' && (await db.user.count({ where: { isAdmin: true, status: 'active' } })) <= 1) throw Object.assign(new Error('This is the last active admin. Make someone else an admin first.'), { status: 400 });

  // Disable first: if anything below fails, the person can no longer sign in and the delete can be retried.
  await db.user.update({ where: { id: userId }, data: { status: 'disabled' } });
  await db.userSession.deleteMany({ where: { userId } });
  await db.apiToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });

  const counts = { sessions: 0, events: 0, askThreads: 0, inbox: 0, seats: 0 };
  for (const s of await db.session.findMany({ where: { userId }, select: { id: true } })) {
    counts.events += await deleteSessionFully(s.id);
    counts.sessions++;
  }
  counts.askThreads = (await db.chatThread.deleteMany({ where: { userId } })).count;
  await db.chatMessage.updateMany({ where: { authorUserId: userId }, data: { authorUserId: null } });
  counts.inbox = (await db.inboxMention.deleteMany({ where: { userId } })).count;
  await db.outboundNotification.deleteMany({ where: { recipient: userId } });
  counts.seats = (await db.role.updateMany({ where: { userId }, data: { userId: null } })).count;
  await db.workItem.updateMany({ where: { assigneeUserId: userId }, data: { assigneeUserId: null } });
  await db.decisionRequest.updateMany({ where: { assigneeUserId: userId }, data: { assigneeUserId: null } });
  await db.user.delete({ where: { id: userId } }); // memberships, sign-ins and tokens cascade
  await audit('owner', 'people.data_deleted', userId, counts);
  return counts;
}
