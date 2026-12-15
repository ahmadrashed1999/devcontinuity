import { AsyncLocalStorage } from 'node:async_hooks';

/** Who is making the current request (server mode). Personal mode does not create a context. */
export type ActorKind = 'personal' | 'breakglass' | 'user' | 'system' | 'run';

export interface ActorMembership {
  id?: string;
  departmentId: string | null;
  level: string;
}

export interface Actor {
  kind: ActorKind;
  isAdmin: boolean;
  /** Text stored in AuditEvent.actor (email, "break-glass", "owner"...). */
  label: string;
  userId?: string;
  email?: string;
  name?: string;
  tokenId?: string;
  tokenKind?: string;
  /** Run-scoped token actor details. */
  runId?: string;
  workItemId?: string | null;
  authSource?: 'session' | 'alb' | 'oidc' | 'magic' | 'token' | 'run';
  sessionHash?: string;
  memberships?: ActorMembership[];
}

export interface RequestContext {
  actor: Actor;
  /** Set by audit(): true when this request already wrote an audit event. */
  audited: boolean;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithActor<T>(actor: Actor, fn: () => Promise<T>): Promise<T> {
  return storage.run({ actor, audited: false }, fn);
}

export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

export function currentActor(): Actor | undefined {
  return storage.getStore()?.actor;
}
