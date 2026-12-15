import { serverMode } from '../config';
import { getSetting, parseJson, prisma, setSetting } from '../db';
import { sendSmtpMessage, smtpConfigured } from '../auth/magic';
import { redactSecrets } from '../security/redact';
import { deleteSecret, getSecret, listSecretNames, setSecret } from '../security/vault';

export type NotifyChannel = 'slack' | 'teams' | 'email';
export const OUTBOUND_MAX_ATTEMPTS = 5;
export const OUTBOUND_RETRY_BASE_MS = 30_000;

export interface CompanyNotifyPrefs {
  slack: boolean;
  teams: boolean;
}

export interface UserNotifyPrefs {
  slack: boolean;
  teams: boolean;
  email: boolean;
}

const companyPrefsKey = 'notifyCompanyPrefs';
const userPrefsKey = 'notifyUserPrefs';

export function notifySecretName(scope: 'company' | 'user', channel: 'slack' | 'teams', userId?: string): string {
  return scope === 'company' ? `notify:company:${channel}` : `notify:user:${userId}:${channel}`;
}

/**
 * The server posts to these URLs, so only the real Slack and Teams webhook hosts are accepted:
 * anything else would let a user make the server call internal services (SSRF).
 */
const WEBHOOK_HOSTS: Record<'slack' | 'teams', RegExp> = {
  slack: /^hooks\.slack\.com$/,
  // Teams incoming webhooks (*.webhook.office.com) and Teams Workflows (Power Automate).
  teams: /^([a-z0-9-]+\.)*(webhook\.office\.com|outlook\.office\.com|logic\.azure\.com|api\.powerplatform\.com)$/,
};

export function validateWebhookUrl(raw: unknown, channel?: 'slack' | 'teams'): string {
  if (typeof raw !== 'string' || !raw.trim()) throw Object.assign(new Error('A webhook URL is required.'), { status: 400 });
  const u = (() => {
    try {
      return new URL(raw.trim());
    } catch {
      throw Object.assign(new Error('Enter a valid webhook URL.'), { status: 400 });
    }
  })();
  if (u.protocol !== 'https:') throw Object.assign(new Error('Webhook URLs must use https://.'), { status: 400 });
  if (u.username || u.password) throw Object.assign(new Error('Webhook URLs must not contain credentials.'), { status: 400 });
  if (raw.trim().length > 1000) throw Object.assign(new Error('Webhook URL is too long.'), { status: 400 });
  if (u.port && u.port !== '443') throw Object.assign(new Error('Webhook URLs must use the standard https port.'), { status: 400 });
  const hosts = channel ? [WEBHOOK_HOSTS[channel]] : Object.values(WEBHOOK_HOSTS);
  if (!hosts.some((re) => re.test(u.hostname))) {
    throw Object.assign(new Error(channel === 'teams' ? 'Use a Microsoft Teams webhook URL (webhook.office.com or a Teams workflow URL).' : channel === 'slack' ? 'Use a Slack incoming webhook URL (https://hooks.slack.com/...).' : 'Use a Slack or Microsoft Teams webhook URL.'), { status: 400 });
  }
  return u.toString();
}

export async function getCompanyNotifyPrefs(): Promise<CompanyNotifyPrefs> {
  const p = await getSetting<Partial<CompanyNotifyPrefs>>(companyPrefsKey, {});
  return { slack: p.slack === true, teams: p.teams === true };
}

export async function getUserNotifyPrefsMap(): Promise<Record<string, UserNotifyPrefs>> {
  const m = await getSetting<Record<string, Partial<UserNotifyPrefs>>>(userPrefsKey, {});
  const out: Record<string, UserNotifyPrefs> = {};
  for (const [k, v] of Object.entries(m ?? {})) out[k] = { slack: v?.slack === true, teams: v?.teams === true, email: v?.email === true };
  return out;
}

export async function getNotifyChannels(userId?: string | null, canManage = false) {
  const [companyPrefs, userPrefs, names] = await Promise.all([getCompanyNotifyPrefs(), getUserNotifyPrefsMap(), listSecretNames()]);
  const own = userId ? userPrefs[userId] ?? { slack: false, teams: false, email: false } : { slack: false, teams: false, email: false };
  return {
    company: {
      canManage,
      slack: companyPrefs.slack && names.includes(notifySecretName('company', 'slack')),
      teams: companyPrefs.teams && names.includes(notifySecretName('company', 'teams')),
      slackConfigured: names.includes(notifySecretName('company', 'slack')),
      teamsConfigured: names.includes(notifySecretName('company', 'teams')),
    },
    user: {
      slack: own.slack && !!userId && names.includes(notifySecretName('user', 'slack', userId)),
      teams: own.teams && !!userId && names.includes(notifySecretName('user', 'teams', userId)),
      email: own.email && smtpConfigured(),
      slackConfigured: !!userId && names.includes(notifySecretName('user', 'slack', userId)),
      teamsConfigured: !!userId && names.includes(notifySecretName('user', 'teams', userId)),
      emailAvailable: smtpConfigured(),
    },
  };
}

export async function setCompanyNotify(input: { slackUrl?: unknown; teamsUrl?: unknown; slack?: unknown; teams?: unknown }) {
  const prefs = await getCompanyNotifyPrefs();
  if (input.slackUrl !== undefined) {
    if (typeof input.slackUrl === 'string' && input.slackUrl.trim()) {
      await setSecret(notifySecretName('company', 'slack'), validateWebhookUrl(input.slackUrl, 'slack'));
      prefs.slack = input.slack === false ? false : true;
    } else {
      await deleteSecret(notifySecretName('company', 'slack'));
      prefs.slack = false;
    }
  }
  if (typeof input.slack === 'boolean') prefs.slack = input.slack;
  if (input.teamsUrl !== undefined) {
    if (typeof input.teamsUrl === 'string' && input.teamsUrl.trim()) {
      await setSecret(notifySecretName('company', 'teams'), validateWebhookUrl(input.teamsUrl, 'teams'));
      prefs.teams = input.teams === false ? false : true;
    } else {
      await deleteSecret(notifySecretName('company', 'teams'));
      prefs.teams = false;
    }
  }
  if (typeof input.teams === 'boolean') prefs.teams = input.teams;
  await setSetting(companyPrefsKey, prefs);
  return getNotifyChannels(null, true);
}

export async function setUserNotify(userId: string, input: { slackUrl?: unknown; teamsUrl?: unknown; slack?: unknown; teams?: unknown; email?: unknown }) {
  const map = await getUserNotifyPrefsMap();
  const prefs = map[userId] ?? { slack: false, teams: false, email: false };
  if (input.slackUrl !== undefined) {
    if (typeof input.slackUrl === 'string' && input.slackUrl.trim()) {
      await setSecret(notifySecretName('user', 'slack', userId), validateWebhookUrl(input.slackUrl, 'slack'));
      prefs.slack = input.slack === false ? false : true;
    } else {
      await deleteSecret(notifySecretName('user', 'slack', userId));
      prefs.slack = false;
    }
  }
  if (typeof input.slack === 'boolean') prefs.slack = input.slack;
  if (input.teamsUrl !== undefined) {
    if (typeof input.teamsUrl === 'string' && input.teamsUrl.trim()) {
      await setSecret(notifySecretName('user', 'teams', userId), validateWebhookUrl(input.teamsUrl, 'teams'));
      prefs.teams = input.teams === false ? false : true;
    } else {
      await deleteSecret(notifySecretName('user', 'teams', userId));
      prefs.teams = false;
    }
  }
  if (typeof input.teams === 'boolean') prefs.teams = input.teams;
  if (typeof input.email === 'boolean') prefs.email = input.email;
  map[userId] = prefs;
  await setSetting(userPrefsKey, map);
  return getNotifyChannels(userId, false);
}

/**
 * Called from notify(): queues Slack/Teams/email deliveries for the configured company and user
 * channels. Payloads are redacted and never contain webhook URLs or secrets.
 */
export async function enqueueNotification(input: { level: string; title: string; body?: string | null; link?: string | null }): Promise<number> {
  try {
    if (!serverMode()) return 0;
    const [companyPrefs, userPrefs, names] = await Promise.all([getCompanyNotifyPrefs(), getUserNotifyPrefsMap(), listSecretNames()]);
    const payload = JSON.stringify({
      level: ['info', 'success', 'warning', 'error'].includes(input.level) ? input.level : 'info',
      title: redactSecrets(input.title).slice(0, 200),
      body: input.body ? redactSecrets(input.body).slice(0, 2000) : null,
      link: input.link ?? null,
    });
    const rows: { channel: NotifyChannel; recipient: string; payload: string }[] = [];
    if (companyPrefs.slack && names.includes(notifySecretName('company', 'slack'))) rows.push({ channel: 'slack', recipient: 'company', payload });
    if (companyPrefs.teams && names.includes(notifySecretName('company', 'teams'))) rows.push({ channel: 'teams', recipient: 'company', payload });
    const wantedUsers = Object.entries(userPrefs).filter(([, p]) => p.slack || p.teams || (p.email && smtpConfigured()));
    if (wantedUsers.length) {
      const active = await prisma().user.findMany({ where: { id: { in: wantedUsers.map(([id]) => id) }, status: 'active' }, select: { id: true } });
      const activeIds = new Set(active.map((u) => u.id));
      for (const [userId, p] of wantedUsers) {
        if (!activeIds.has(userId)) continue;
        if (p.slack && names.includes(notifySecretName('user', 'slack', userId))) rows.push({ channel: 'slack', recipient: userId, payload });
        if (p.teams && names.includes(notifySecretName('user', 'teams', userId))) rows.push({ channel: 'teams', recipient: userId, payload });
        if (p.email && smtpConfigured()) rows.push({ channel: 'email', recipient: userId, payload });
      }
    }
    if (!rows.length) return 0;
    await prisma().outboundNotification.createMany({ data: rows });
    return rows.length;
  } catch {
    return 0; // notifications must never break the caller
  }
}

function notificationText(p: { level?: string; title: string; body?: string | null; link?: string | null }): string {
  return `[${p.level ?? 'info'}] ${p.title}${p.body ? `\n${p.body}` : ''}${p.link ? `\n${p.link}` : ''}`;
}

async function deliver(row: { channel: string; recipient: string; payload: string }, opts: { fetchImpl?: typeof fetch; sendEmail?: (m: { to: string; subject: string; text: string }) => Promise<void> }): Promise<void> {
  const p = parseJson<{ level?: string; title?: string; body?: string | null; link?: string | null }>(row.payload, { title: '' });
  const title = p.title ?? 'DevContinuity notification';
  const text = notificationText({ ...p, title });
  if (row.channel === 'slack' || row.channel === 'teams') {
    const secret = row.recipient === 'company' ? notifySecretName('company', row.channel) : notifySecretName('user', row.channel, row.recipient);
    const url = await getSecret(secret);
    if (!url) throw new Error(`No ${row.channel} webhook is configured.`);
    const body = row.channel === 'slack' ? { text } : { '@type': 'MessageCard', '@context': 'https://schema.org/extensions', summary: title, title, text };
    const fetchImpl = opts.fetchImpl ?? fetch;
    const res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`${row.channel} webhook returned HTTP ${res.status}.`);
    return;
  }
  if (row.channel === 'email') {
    const user = await prisma().user.findUnique({ where: { id: row.recipient }, select: { email: true, status: true } });
    if (!user || user.status !== 'active') throw new Error('Recipient is no longer active.');
    const sender = opts.sendEmail ?? ((m: { to: string; subject: string; text: string }) => sendSmtpMessage(m));
    await sender({ to: user.email, subject: title.slice(0, 150), text: text.slice(0, 8000) });
    return;
  }
  throw new Error(`Unknown notification channel: ${row.channel}`);
}

/**
 * Worker delivery loop: claims due rows atomically (safe with several workers), sends them,
 * retries failures with exponential backoff and never logs webhook URLs or secrets.
 */
export async function processOutboundNotifications(opts: { limit?: number; fetchImpl?: typeof fetch; sendEmail?: (m: { to: string; subject: string; text: string }) => Promise<void>; now?: Date; retryBaseMs?: number } = {}): Promise<{ sent: number; retried: number; failed: number }> {
  const db = prisma();
  const now = opts.now ?? new Date();
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const rows = await db.outboundNotification.findMany({
    where: { status: { in: ['pending', 'failed'] }, nextAttemptAt: { lte: now }, attempts: { lt: OUTBOUND_MAX_ATTEMPTS } },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
  let sent = 0;
  let retried = 0;
  let failed = 0;
  for (const row of rows) {
    const claimed = await db.outboundNotification.updateMany({
      where: { id: row.id, status: row.status, attempts: row.attempts },
      data: { status: 'sending' },
    });
    if (claimed.count !== 1) continue;
    try {
      await deliver(row, opts);
      await db.outboundNotification.update({ where: { id: row.id }, data: { status: 'sent', sentAt: new Date(), attempts: row.attempts + 1, lastError: null } });
      sent++;
    } catch (e) {
      const attempts = row.attempts + 1;
      const finalFailure = attempts >= OUTBOUND_MAX_ATTEMPTS;
      const base = opts.retryBaseMs ?? OUTBOUND_RETRY_BASE_MS;
      const nextAttemptAt = new Date(now.getTime() + base * 2 ** Math.max(0, attempts - 1));
      await db.outboundNotification.update({
        where: { id: row.id },
        data: {
          attempts,
          lastError: redactSecrets((e as Error).message ?? 'Delivery failed').slice(0, 500),
          status: finalFailure ? 'failed' : 'pending',
          ...(finalFailure ? {} : { nextAttemptAt }),
        },
      });
      if (finalFailure) failed++;
      else retried++;
    }
  }
  return { sent, retried, failed };
}
