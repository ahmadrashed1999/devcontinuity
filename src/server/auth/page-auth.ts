import { cookies, headers } from 'next/headers';
import { serverMode } from '../config';
import { resolveActorFromServerHeaders, type AuthFailureReason } from './actor';
import { capabilities, type Capabilities } from './permissions';
import type { Actor } from './context';

export interface PageAuthInfo {
  mode: 'personal' | 'server';
  actor: Actor | null;
  reason?: AuthFailureReason;
  auth: { label: string; name?: string; email?: string; isAdmin: boolean; breakglass?: boolean } | null;
  permissions: Capabilities;
  pathname: string;
}

/** Server components (root layout, settings, sign-in): who is signed in and what may they do. */
export async function getPageAuth(): Promise<PageAuthInfo> {
  if (!serverMode()) {
    const owner: Actor = { kind: 'personal', isAdmin: true, label: 'owner' };
    return {
      mode: 'personal',
      actor: owner,
      auth: { label: 'Owner', name: 'Owner', isAdmin: true },
      permissions: capabilities(owner),
      pathname: '',
    };
  }
  const h = await headers();
  const c = await cookies();
  const pathname = h.get('x-dc-pathname') ?? '';
  const result = await resolveActorFromServerHeaders(c, h);
  const actor = result.actor;
  const auth =
    actor && actor.kind !== 'system'
      ? actor.kind === 'breakglass'
        ? { label: 'Break-glass admin', name: 'Break-glass admin', email: 'break-glass', isAdmin: true, breakglass: true }
        : { label: actor.email ?? actor.label, name: actor.name, email: actor.email, isAdmin: actor.isAdmin }
      : null;
  return { mode: 'server', actor, reason: result.reason, auth, permissions: capabilities(actor), pathname };
}
