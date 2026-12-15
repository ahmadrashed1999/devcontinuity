import { getRequestContext } from './auth/context';
import { getSetting, prisma } from './db';
import { enqueueNotification } from './notify/outbound';
import { redactSecrets } from './security/redact';

/**
 * Append-only audit trail. The UI can read it but has no way to edit or delete entries.
 * In server mode the acting user or API token from the request context is recorded in
 * actorUserId/actorTokenId (actor text = their email / break-glass). Personal mode keeps the
 * plain actor text ("owner") with null ids.
 */
export async function audit(actor: string, action: string, target?: string | null, detail?: unknown): Promise<void> {
  const ctx = getRequestContext();
  let actorText = actor;
  let actorUserId: string | null = null;
  let actorTokenId: string | null = null;
  if (ctx?.actor) {
    ctx.audited = true;
    if (ctx.actor.kind === 'user') {
      actorText = ctx.actor.email ?? ctx.actor.label;
      actorUserId = ctx.actor.userId ?? null;
      actorTokenId = ctx.actor.tokenId ?? null;
    } else if (ctx.actor.kind === 'breakglass') {
      actorText = 'break-glass';
    } else if (ctx.actor.kind === 'run') {
      actorText = ctx.actor.label;
    }
  }
  await prisma()
    .auditEvent.create({ data: { actor: actorText, actorUserId, actorTokenId, action, target: target ?? null, detail: detail === undefined ? null : redactSecrets(JSON.stringify(detail)).slice(0, 8000) } })
    .catch(() => undefined);
}

export type NotifyLevel = 'info' | 'success' | 'warning' | 'error';

/** In-app notification (shown in the bell and as a Windows balloon by the tray app). */
export async function notify(level: NotifyLevel, title: string, body?: string, link?: string, dedupeKey?: string): Promise<void> {
  const data = { level, title: title.slice(0, 200), body: body ? redactSecrets(body).slice(0, 2000) : null, link: link ?? null };
  try {
    // A repeated dedupeKey is a no-op, so it is not sent to Slack, Teams or email again either.
    if (dedupeKey && (await prisma().notification.findUnique({ where: { dedupeKey }, select: { id: true } }))) return;
    await prisma().notification.create({ data: { ...data, dedupeKey: dedupeKey ?? null } });
    await enqueueNotification({ level, title, body: data.body, link });
  } catch {
    /* notifications must never break the caller */
  }
}

export async function isKillSwitchOn(): Promise<boolean> {
  return getSetting<boolean>('killSwitch', false);
}
