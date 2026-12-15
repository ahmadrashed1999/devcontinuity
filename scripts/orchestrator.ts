#!/usr/bin/env node
/**
 * DevContinuity orchestrator: the always-on background service.
 *  - Auto-sync: watches every supported agent's data and the live-capture spool, and imports
 *    sessions as they happen.
 *  - Scheduler: daily/weekly briefs, worktree scans, asset archiving, owner-created jobs.
 *  - AI organization (optional, off by default): plans orders, runs approved work, reviews.
 * Started by the tray app (or `npm run orchestrator`). Survives browser closes.
 */
import './_env';
import fs from 'node:fs';
import path from 'node:path';
import { dataPath, ensureDir, serverMode } from '../src/server/config';
import { disconnectDb, ensureDb, prisma, setSetting } from '../src/server/db';
import { aiOrgEnabled } from '../src/server/features';
import { isLocked, withLock } from '../src/server/lock';
import { abortAll, activeCount, tick } from '../src/modules/org/server/engine';
import { schedulerTick } from '../src/server/scheduler';
import { processOutboundNotifications } from '../src/server/notify/outbound';
import { applyRetention } from '../src/server/retention';
import { checkDepartmentBudgets } from '../src/server/costs';
import { jsonLogs, logQueueDepth } from '../src/server/observability';
import { seedOrg } from '../src/modules/org/server/seed';
import { AutoSync } from '../src/server/sync/watcher';

const logFile = path.join(ensureDir(dataPath('logs')), 'orchestrator.log');
function log(m: string) {
  const line = `${new Date().toISOString()} ${m}\n`;
  process.stdout.write(line);
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 5 * 1024 * 1024) fs.renameSync(logFile, `${logFile}.1`);
    fs.appendFileSync(logFile, line);
  } catch {
    /* logging must not crash the service */
  }
}

async function main() {
  await ensureDb();
  if (await aiOrgEnabled()) {
    // Several workers may start together (server mode): one seeds, the others skip.
    const seeded = await withLock('seed-org', 5 * 60_000, () => seedOrg());
    if (isLocked(seeded)) log(`orchestrator started (pid ${process.pid}); AI organization on (another worker is seeding it)`);
    else log(`orchestrator started (pid ${process.pid}); AI organization on: ${seeded.departments} department(s), ${seeded.roles} role(s)`);
  } else log(`orchestrator started (pid ${process.pid}); AI organization off (Settings → Features)`);
  // Work that was mid-flight when the service stopped goes back to the queue. In server mode other
  // workers may be running: there, each tick requeues only work whose worker's lease expired.
  if (!serverMode()) {
    await prisma().workItem.updateMany({ where: { status: { in: ['running', 'head_review', 'qa', 'security_review', 'changes_requested'] } }, data: { status: 'queued', claimedBy: null, claimedUntil: null } });
    await prisma().order.updateMany({ where: { status: 'planning' }, data: { claimedBy: null, claimedUntil: null } });
    await prisma().run.updateMany({ where: { status: 'running' }, data: { status: 'cancelled', error: 'Orchestrator restarted.', finishedAt: new Date() } });
  }

  const sync = new AutoSync();
  sync.log = log;
  if (serverMode()) {
    // Employees send their agent data with the company connector; the server never imports its own disk.
    log('auto-sync off in server mode: employee machines send data with the company connector');
  } else {
    await sync.start();
  }

  let stopping = false;
  const heartbeat = async () => setSetting('orchestrator', { pid: process.pid, at: new Date().toISOString(), active: activeCount() }).catch(() => undefined);
  await heartbeat();
  const deliverNotifications = async () => {
    const res = await withLock('outbound-notify', 25_000, () => processOutboundNotifications());
    if (isLocked(res)) return;
    if (res.sent || res.retried || res.failed) log(`notifications: ${res.sent} sent, ${res.retried} retrying, ${res.failed} failed`);
  };
  // Department budget alerts and data retention, once per worker fleet (lock), in bounded batches.
  const housekeeping = async () => {
    const res = await withLock('housekeeping', 10 * 60_000, async () => {
      const alerts = await checkDepartmentBudgets();
      return { alerts, retention: await applyRetention() };
    });
    if (isLocked(res)) return;
    const r = res.retention;
    if (res.alerts) log(`budgets: ${res.alerts} department alert(s)`);
    if (r.sessions || r.runs || r.audit || r.notifications) log(`retention: ${r.sessions} session(s) / ${r.events} event(s), ${r.runs} run(s), ${r.audit} audit, ${r.notifications} notification(s) removed${r.more ? '; more next pass' : ''}`);
  };
  const queueDepth = async () => {
    const db = prisma();
    const [work, outbound, jobs] = await Promise.all([db.workItem.count({ where: { status: 'queued' } }), db.outboundNotification.count({ where: { status: 'pending' } }), db.job.count({ where: { status: 'running' } })]);
    logQueueDepth('workitems', work);
    logQueueDepth('notifications', outbound);
    logQueueDepth('jobs', jobs);
  };
  const timers = [
    setInterval(() => void housekeeping().catch((e) => log(`housekeeping error: ${(e as Error).message}`)), 15 * 60_000),
    ...(jsonLogs() ? [setInterval(() => void queueDepth().catch(() => undefined), 60_000)] : []),
    setInterval(() => void heartbeat(), 10_000),
    setInterval(() => void tick(log).catch((e) => log(`engine error: ${(e as Error).message}`)), 3_000),
    setInterval(() => void schedulerTick(log).catch((e) => log(`scheduler error: ${(e as Error).message}`)), 30_000),
    setInterval(() => void deliverNotifications().catch((e) => log(`notify error: ${(e as Error).message}`)), 15_000),
  ];
  void schedulerTick(log);
  void housekeeping().catch((e) => log(`housekeeping error: ${(e as Error).message}`));
  void deliverNotifications().catch((e) => log(`notify error: ${(e as Error).message}`));

  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    log('orchestrator stopping');
    timers.forEach(clearInterval);
    sync.stop();
    abortAll();
    await setSetting('orchestrator', { pid: null, at: new Date().toISOString(), stopped: true }).catch(() => undefined);
    await disconnectDb();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('uncaughtException', (e) => log(`uncaught: ${e.stack ?? e.message}`));
  process.on('unhandledRejection', (e) => log(`unhandled: ${(e as Error)?.stack ?? String(e)}`));
}

main().catch((e) => {
  log(`fatal: ${(e as Error).stack ?? e}`);
  process.exit(1);
});
