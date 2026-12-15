import type { NextRequest } from 'next/server';

/**
 * One permission table for the whole API.
 *
 * Access levels apply per department; a company-wide membership (departmentId = null) applies to
 * every department. Personal mode has one owner who is an admin of everything (handled in can()).
 * Every route declares one action from this table; a route without a known action is refused.
 */

export const ACCESS_LEVELS = ['viewer', 'member', 'manager', 'admin'] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

const RANK: Record<AccessLevel, number> = { viewer: 1, member: 2, manager: 3, admin: 4 };

export interface PermissionRule {
  minLevel: AccessLevel;
  /** true: the route checks the actor's level in one department (resolved from path/body). */
  departmentScoped: boolean;
  /** true: allowed without a signed-in user (sign-in endpoints and health only). */
  public?: boolean;
  /** true: used by MCP tools or internal checks rather than a route in the router. */
  internal?: boolean;
}

export const PERMISSIONS = {
  public: { minLevel: 'viewer', departmentScoped: false, public: true },
  read: { minLevel: 'viewer', departmentScoped: false },
  write: { minLevel: 'member', departmentScoped: false },
  ingest: { minLevel: 'viewer', departmentScoped: false },
  analyze: { minLevel: 'member', departmentScoped: false },
  costs: { minLevel: 'manager', departmentScoped: false },
  audit: { minLevel: 'manager', departmentScoped: false },
  config: { minLevel: 'admin', departmentScoped: false },
  people: { minLevel: 'admin', departmentScoped: false },
  tokens: { minLevel: 'viewer', departmentScoped: false },
  org: { minLevel: 'admin', departmentScoped: false },
  'org.department': { minLevel: 'manager', departmentScoped: true },
  'org.role': { minLevel: 'manager', departmentScoped: true },
  workitem: { minLevel: 'manager', departmentScoped: true },
  'office.read': { minLevel: 'viewer', departmentScoped: true },
  'office.use': { minLevel: 'member', departmentScoped: true },
  'decision.answer': { minLevel: 'member', departmentScoped: false },
  mcp: { minLevel: 'viewer', departmentScoped: false },
  inbox: { minLevel: 'viewer', departmentScoped: false },
  'run.report': { minLevel: 'viewer', departmentScoped: false },
  'workitem.claim': { minLevel: 'member', departmentScoped: true, internal: true },
  'workitem.result': { minLevel: 'member', departmentScoped: true, internal: true },
} as const satisfies Record<string, PermissionRule>;

export type PermissionAction = keyof typeof PERMISSIONS;

/** 4th element of every route tuple: the action and, for department-scoped actions, a resolver. */
export interface RouteAccess {
  action: PermissionAction;
  department?: (req: NextRequest, m: string[]) => string | null | Promise<string | null>;
}

export interface MembershipLike {
  departmentId: string | null;
  level: string;
}

export interface PermissionSubject {
  /** personal = local owner; breakglass = DEVCONTINUITY_API_TOKEN; user = signed-in person. */
  kind: 'personal' | 'breakglass' | 'user' | 'system' | 'run';
  isAdmin: boolean;
  memberships?: MembershipLike[];
  userId?: string;
}

export function isAccessLevel(v: unknown): v is AccessLevel {
  return typeof v === 'string' && (ACCESS_LEVELS as readonly string[]).includes(v);
}

function rank(level: string | undefined): number {
  return level && level in RANK ? RANK[level as AccessLevel] : 0;
}

function maxLevel(levels: string[]): number {
  return levels.reduce((m, l) => Math.max(m, rank(l)), 0);
}

/**
 * Checks one action for one actor. A department-scoped action needs a department id and the
 * actor's level in that department (a company-wide membership counts). A company-wide action
 * with minimum "admin" needs a company-wide admin membership (or User.isAdmin); lower company
 * actions accept the actor's highest membership, and every active user can at least read.
 */
export function can(subject: PermissionSubject | null | undefined, action: PermissionAction, departmentId?: string | null): boolean {
  if (!subject) return false;
  if (subject.kind === 'personal' || subject.kind === 'breakglass') return true;
  if (action === 'run.report') return subject.kind === 'run';
  if (subject.kind === 'run') return false;
  const rule: PermissionRule | undefined = (PERMISSIONS as Record<string, PermissionRule>)[action];
  if (!rule) return false;
  if (subject.isAdmin) return true;
  const memberships = subject.memberships ?? [];
  if (rule.departmentScoped) {
    if (!departmentId) return false;
    return maxLevel(memberships.filter((m) => m.departmentId === null || m.departmentId === departmentId).map((m) => m.level)) >= rank(rule.minLevel);
  }
  if (rule.minLevel === 'admin') {
    return memberships.some((m) => m.departmentId === null && m.level === 'admin');
  }
  const levels = memberships.map((m) => m.level);
  const effective = Math.max(maxLevel(levels), RANK.viewer);
  return effective >= rank(rule.minLevel);
}

/** Booleans the UI uses to hide actions the API would refuse. */
export function capabilities(subject: PermissionSubject | null | undefined) {
  return {
    admin: can(subject, 'config'),
    people: can(subject, 'people'),
    org: can(subject, 'org'),
    costs: can(subject, 'costs'),
    audit: can(subject, 'audit'),
    tokens: can(subject, 'tokens'),
    write: can(subject, 'write'),
  };
}

export type Capabilities = ReturnType<typeof capabilities>;
