import { getSetting, setSetting, prisma } from '@/server/db';
import { CLI_EXECUTORS, CUSTOM_PREFIX, getCustomExecutors } from './executors';

/**
 * Phase 6 company policies: which agent executors the company allows, the highest autonomy any
 * role may use, and per-department kill switches. Stored in settings so every web/worker copy sees
 * the same policy without a schema migration.
 */

export const AUTONOMY_LEVELS = ['L0', 'L1', 'L2', 'L3'] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

export interface CompanyPolicies {
  /** null = every configured executor is allowed; otherwise only these executor ids. */
  allowedExecutors: string[] | null;
  autonomyLimit: AutonomyLevel;
  /** Department key -> true while that department is paused by a kill switch. */
  departmentKillSwitches: Record<string, boolean>;
}

export const POLICY_KEYS = {
  allowedExecutors: 'allowedExecutors',
  autonomyLimit: 'autonomyLimit',
  departmentKillSwitches: 'departmentKillSwitches',
} as const;

const AUTONOMY_RANK: Record<AutonomyLevel, number> = { L0: 0, L1: 1, L2: 2, L3: 3 };

export function isAutonomyLevel(v: unknown): v is AutonomyLevel {
  return typeof v === 'string' && (AUTONOMY_LEVELS as readonly string[]).includes(v);
}

export function autonomyRank(v: string): number {
  return isAutonomyLevel(v) ? AUTONOMY_RANK[v] : 1;
}

export function clampAutonomy(level: string, limit: string): AutonomyLevel {
  const l = isAutonomyLevel(level) ? level : 'L1';
  if (!isAutonomyLevel(limit)) return l;
  return AUTONOMY_RANK[l] > AUTONOMY_RANK[limit] ? limit : l;
}

export function effectiveAutonomy(level: string, limit: string): AutonomyLevel {
  return clampAutonomy(level, limit);
}

export function builtinExecutors(): string[] {
  return ['api', ...CLI_EXECUTORS];
}

/** Every executor id currently configurable: API model, built-in CLIs and custom CLI agents. */
export async function availableExecutors(): Promise<{ id: string; label: string }[]> {
  const custom = await getCustomExecutors();
  return [
    { id: 'api', label: 'API model' },
    ...CLI_EXECUTORS.map((e) => ({ id: e, label: e })),
    ...custom.map((c) => ({ id: `${CUSTOM_PREFIX}${c.key}`, label: c.name })),
  ];
}

export function validateExecutorId(executor: unknown, customKeys: Iterable<string>): string {
  const v = typeof executor === 'string' ? executor.trim() : '';
  const customSet = new Set(customKeys);
  if (v === 'api' || (CLI_EXECUTORS as readonly string[]).includes(v) || (v.startsWith(CUSTOM_PREFIX) && customSet.has(v.slice(CUSTOM_PREFIX.length)))) return v;
  throw Object.assign(new Error(`Unknown agent executor: ${v || '(empty)'}.`), { status: 400 });
}

export async function getCompanyPolicies(): Promise<CompanyPolicies> {
  const [allowed, limit, switches] = await Promise.all([
    getSetting<string[] | null>(POLICY_KEYS.allowedExecutors, null),
    getSetting<string>(POLICY_KEYS.autonomyLimit, 'L3'),
    getSetting<Record<string, boolean>>(POLICY_KEYS.departmentKillSwitches, {}),
  ]);
  return {
    allowedExecutors: Array.isArray(allowed) ? allowed.filter((x) => typeof x === 'string') : null,
    autonomyLimit: isAutonomyLevel(limit) ? limit : 'L3',
    departmentKillSwitches: Object.fromEntries(Object.entries(switches ?? {}).filter(([, v]) => v === true)),
  };
}

export async function executorAllowed(executor: string | null | undefined, policies?: CompanyPolicies): Promise<boolean> {
  if (!executor) return false;
  const p = policies ?? (await getCompanyPolicies());
  if (p.allowedExecutors === null) return true;
  return p.allowedExecutors.includes(executor);
}

export interface PolicyInput {
  allowedExecutors?: unknown;
  autonomyLimit?: unknown;
  departmentKillSwitches?: unknown;
}

/**
 * Validates and stores company policies. Lowering the autonomy limit immediately clamps every
 * existing role above it. Returns the number of roles changed and departments currently paused.
 */
export async function setCompanyPolicies(input: PolicyInput): Promise<{ policies: CompanyPolicies; changedRoles: number; killedDepartmentIds: string[] }> {
  const current = await getCompanyPolicies();
  const next: CompanyPolicies = { ...current };
  if (input.allowedExecutors !== undefined) {
    if (input.allowedExecutors === null) next.allowedExecutors = null;
    else {
      if (!Array.isArray(input.allowedExecutors)) throw Object.assign(new Error('allowedExecutors must be a list of executor ids or null to allow all.'), { status: 400 });
      const custom = (await getCustomExecutors()).map((c) => c.key);
      const clean = [...new Set(input.allowedExecutors.map((e) => validateExecutorId(e, custom)))];
      if (clean.length === 0) throw Object.assign(new Error('Choose at least one allowed agent, or allow all agents.'), { status: 400 });
      next.allowedExecutors = clean;
    }
  }
  if (input.autonomyLimit !== undefined) {
    if (!isAutonomyLevel(input.autonomyLimit)) throw Object.assign(new Error('Invalid autonomy limit.'), { status: 400 });
    next.autonomyLimit = input.autonomyLimit;
  }
  if (input.departmentKillSwitches !== undefined) {
    if (!input.departmentKillSwitches || typeof input.departmentKillSwitches !== 'object' || Array.isArray(input.departmentKillSwitches)) throw Object.assign(new Error('departmentKillSwitches must be an object of department keys to true/false.'), { status: 400 });
    const depts = await prisma().department.findMany({ select: { key: true } });
    const known = new Set(depts.map((d) => d.key));
    const switches: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(input.departmentKillSwitches as Record<string, unknown>)) {
      if (!known.has(key)) throw Object.assign(new Error(`Unknown department: ${key}.`), { status: 400 });
      if (value === true) switches[key] = true;
    }
    next.departmentKillSwitches = switches;
  }

  await setSetting(POLICY_KEYS.allowedExecutors, next.allowedExecutors);
  await setSetting(POLICY_KEYS.autonomyLimit, next.autonomyLimit);
  await setSetting(POLICY_KEYS.departmentKillSwitches, next.departmentKillSwitches);

  let changedRoles = 0;
  const roles = await prisma().role.findMany({ select: { id: true, autonomy: true } });
  for (const r of roles) {
    const clamped = clampAutonomy(r.autonomy, next.autonomyLimit);
    if (clamped !== r.autonomy) {
      await prisma().role.update({ where: { id: r.id }, data: { autonomy: clamped } });
      changedRoles++;
    }
  }
  const killedKeys = Object.entries(next.departmentKillSwitches).filter(([, on]) => on).map(([k]) => k);
  const killed = killedKeys.length ? await prisma().department.findMany({ where: { key: { in: killedKeys } }, select: { id: true } }) : [];
  return { policies: next, changedRoles, killedDepartmentIds: killed.map((d) => d.id) };
}

/** Department ids currently paused by a per-department kill switch. */
export async function killedDepartmentIds(): Promise<string[]> {
  const policies = await getCompanyPolicies();
  const keys = Object.entries(policies.departmentKillSwitches).filter(([, on]) => on).map(([k]) => k);
  if (!keys.length) return [];
  const rows = await prisma().department.findMany({ where: { key: { in: keys } }, select: { id: true } });
  return rows.map((r) => r.id);
}

export async function isDepartmentKilled(departmentId: string | null | undefined): Promise<boolean> {
  if (!departmentId) return false;
  const policies = await getCompanyPolicies();
  const keys = Object.entries(policies.departmentKillSwitches).filter(([, on]) => on).map(([k]) => k);
  if (!keys.length) return false;
  const row = await prisma().department.findUnique({ where: { id: departmentId }, select: { key: true } });
  return !!row && policies.departmentKillSwitches[row.key] === true;
}
