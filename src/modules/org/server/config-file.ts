import crypto from 'node:crypto';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { z } from 'zod';
import { getBudget } from '@/server/ai/gateway';
import { isAccessLevel } from '@/server/auth/permissions';
import { isValidEmail, normalizeEmail } from '@/server/auth/users';
import { serverMode } from '@/server/config';
import { getSetting, prisma } from '@/server/db';
import { CLI_EXECUTORS, CUSTOM_PREFIX, cleanCustomExecutors, getCustomExecutors, type CustomExecutor } from './executors';
import { AUTONOMY_LEVELS, autonomyRank, clampAutonomy, effectiveAutonomy, getCompanyPolicies, isAutonomyLevel, POLICY_KEYS, type AutonomyLevel, type CompanyPolicies } from './policies';

/**
 * Phase 6: the whole organization as a YAML file (company, policies, budgets, departments, people,
 * roles and custom agents) with schema validation, a dry-run diff and a guarded apply. Import is
 * upsert-based: entities in the file are created/updated, entities missing from the file are left
 * untouched (custom agents are an exact list because that is how they are stored).
 */

export const ORG_CONFIG_VERSION = 1;
export const ORG_CONFIG_MAX_BYTES = 1_000_000;

const Key = z.string().regex(/^[a-z0-9][a-z0-9_-]{1,79}$/, 'Use lowercase letters, digits, underscores or dashes (2-80 characters).');
const EmailSchema = z.string().trim().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Enter a valid email address.');
const Level = z.enum(['ceo', 'head', 'worker']);
const Kind = z.enum(['agent', 'human']);
const Autonomy = z.enum(AUTONOMY_LEVELS);
const Status = z.enum(['active', 'disabled']);
const MemberLevel = z.enum(['viewer', 'member', 'manager', 'admin']);

const CompanySchema = z.object({
  name: z.string().max(120).optional(),
  aiBudget: z.object({ monthlyCapUsd: z.number().min(0).max(10_000_000).optional(), warnAtUsd: z.number().min(0).max(10_000_000).optional() }).optional(),
  policies: z.object({
    allowedExecutors: z.array(z.string().min(1).max(100)).nullable().optional(),
    autonomyLimit: Autonomy.optional(),
    departmentKillSwitches: z.record(z.string(), z.boolean()).optional(),
  }).optional(),
}).optional();

const DepartmentSchema = z.object({
  key: Key,
  name: z.string().trim().min(1, 'Name is required.').max(120),
  nameAr: z.string().trim().max(120).optional(),
  description: z.string().max(2000).nullable().optional(),
  budgetUsd: z.number().min(0).max(10_000_000).nullable().optional(),
  enabled: z.boolean().optional(),
  sort: z.number().int().min(0).max(100_000).optional(),
});

const PersonSchema = z.object({
  email: EmailSchema,
  name: z.string().trim().max(120).optional(),
  isAdmin: z.boolean().optional(),
  status: Status.optional(),
  memberships: z.array(z.object({ department: Key.nullable().optional(), level: MemberLevel })).max(100).optional(),
});

const CustomAgentSchema = z.object({
  key: z.string().min(1).max(60),
  name: z.string().min(1).max(120),
  command: z.string().min(1).max(1000),
  args: z.array(z.string().max(1000)).max(100).optional(),
  input: z.enum(['stdin', 'file']).optional(),
});

const RoleSchema = z.object({
  key: Key,
  department: Key,
  title: z.string().trim().min(1, 'Title is required.').max(150),
  titleAr: z.string().trim().max(150).optional(),
  level: Level.optional(),
  kind: Kind.optional(),
  user: EmailSchema.nullable().optional(),
  reportsTo: Key.nullable().optional(),
  executor: z.string().min(1).max(100).optional(),
  modelRoute: z.string().min(1).max(200).optional(),
  instructions: z.string().max(16_000).optional(),
  autonomy: Autonomy.optional(),
  allowedCommands: z.array(z.string().max(500)).max(100).optional(),
  enabled: z.boolean().optional(),
  sort: z.number().int().min(0).max(100_000).optional(),
});

const OrgConfigSchema = z.object({
  version: z.literal(ORG_CONFIG_VERSION),
  company: CompanySchema,
  departments: z.array(DepartmentSchema).max(500).optional(),
  people: z.array(PersonSchema).max(5000).optional(),
  agents: z.object({ custom: z.array(CustomAgentSchema).max(30).optional() }).optional(),
  roles: z.array(RoleSchema).max(2000).optional(),
}).strict();

export interface OrgConfigDept {
  key: string;
  name: string;
  nameAr: string;
  description: string | null;
  budgetUsd: number | null;
  enabled: boolean;
  sort: number;
}
export interface OrgConfigPerson {
  email: string;
  name: string;
  isAdmin: boolean;
  status: 'active' | 'disabled';
  memberships: { department: string | null; level: string }[];
}
export interface OrgConfigRole {
  key: string;
  department: string;
  title: string;
  titleAr: string;
  level: 'ceo' | 'head' | 'worker';
  kind: 'agent' | 'human';
  user: string | null;
  reportsTo: string | null;
  executor: string;
  modelRoute: string;
  instructions: string;
  autonomy: AutonomyLevel;
  allowedCommands: string[];
  enabled: boolean;
  sort: number;
}
export interface OrgConfigFile {
  version: 1;
  company: {
    name: string;
    aiBudget: { monthlyCapUsd: number; warnAtUsd: number };
    policies: CompanyPolicies;
  };
  departments: OrgConfigDept[];
  people: OrgConfigPerson[];
  agents: { custom: CustomExecutor[] };
  roles: OrgConfigRole[];
}

export interface ConfigChange {
  entity: 'company' | 'budget' | 'policy' | 'department' | 'person' | 'agent' | 'role';
  key: string;
  action: 'create' | 'update' | 'remove';
  changes: { field: string; from: string; to: string }[];
}
export interface ConfigSummary {
  create: number;
  update: number;
  remove: number;
  unchanged: number;
}
export interface ConfigPreview {
  hash: string;
  summary: ConfigSummary;
  changes: ConfigChange[];
  warnings: string[];
  normalized: OrgConfigFile;
}

interface NormalizedInput {
  companyName?: string;
  aiBudget?: { monthlyCapUsd?: number; warnAtUsd?: number };
  allowedExecutors?: string[] | null;
  autonomyLimit?: AutonomyLevel;
  departmentKillSwitches?: Record<string, boolean>;
  departments: OrgConfigDept[];
  people: OrgConfigPerson[];
  customAgents?: CustomExecutor[];
  roles: OrgConfigRole[];
}

function bad(message: string): never {
  throw Object.assign(new Error(message), { status: 400 });
}

function fmt(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map(String).join(', ');
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return String(v);
}

export function parseOrgConfigYaml(yamlText: string): NormalizedInput {
  if (typeof yamlText !== 'string' || !yamlText.trim()) bad('Paste an organization YAML file.');
  if (Buffer.byteLength(yamlText, 'utf8') > ORG_CONFIG_MAX_BYTES) bad('The organization file is too large (max 1 MB).');
  let raw: unknown;
  try {
    raw = parseYaml(yamlText, { maxAliasCount: 100 });
  } catch (e) {
    bad(`Invalid YAML: ${(e as Error).message.split('\n')[0]}`);
  }
  const parsed = OrgConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const lines = parsed.error.issues.slice(0, 25).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    bad(`Invalid organization file:\n${lines.join('\n')}`);
  }
  const doc = parsed.data;
  const departments: OrgConfigDept[] = (doc.departments ?? []).map((d) => ({
    key: d.key,
    name: d.name,
    nameAr: d.nameAr && d.nameAr.trim() ? d.nameAr.trim() : d.name,
    description: d.description ?? null,
    budgetUsd: d.budgetUsd ?? null,
    enabled: d.enabled !== false,
    sort: d.sort ?? 100,
  }));
  const people: OrgConfigPerson[] = (doc.people ?? []).map((p) => {
    const email = normalizeEmail(p.email);
    return {
      email,
      name: p.name && p.name.trim() ? p.name.trim() : email.slice(0, email.indexOf('@')),
      isAdmin: p.isAdmin === true,
      status: p.status ?? 'active',
      memberships: (p.memberships ?? []).map((m) => ({ department: m.department ?? null, level: m.level })),
    };
  });
  const roles: OrgConfigRole[] = (doc.roles ?? []).map((r) => ({
    key: r.key,
    department: r.department,
    title: r.title,
    titleAr: r.titleAr && r.titleAr.trim() ? r.titleAr.trim() : r.title,
    level: r.level ?? 'worker',
    kind: r.kind ?? 'agent',
    user: r.user ? normalizeEmail(r.user) : null,
    reportsTo: r.reportsTo ?? null,
    executor: r.executor ?? 'api',
    modelRoute: r.modelRoute ?? 'worker',
    instructions: r.instructions ?? '',
    autonomy: r.autonomy ?? 'L1',
    allowedCommands: r.allowedCommands ?? [],
    enabled: r.enabled !== false,
    sort: r.sort ?? 500,
  }));

  // Structure checks that do not need the database.
  const dup = (name: string, keys: string[]) => {
    const seen = new Set<string>();
    for (const k of keys) {
      if (seen.has(k)) bad(`Duplicate ${name}: ${k}.`);
      seen.add(k);
    }
  };
  dup('department key', departments.map((d) => d.key));
  dup('role key', roles.map((r) => r.key));
  dup('person email', people.map((p) => p.email));
  for (const p of people) {
    const mSeen = new Set<string>();
    for (const m of p.memberships) {
      const id = m.department ?? '__company__';
      if (mSeen.has(id)) bad(`Person ${p.email}: duplicate membership for ${m.department ?? 'company-wide'}.`);
      mSeen.add(id);
      if (!isAccessLevel(m.level)) bad(`Person ${p.email}: invalid access level ${m.level}.`);
    }
  }
  for (const d of departments) {
    if (d.description !== null && d.description.length > 2000) bad(`Department ${d.key}: description is too long.`);
  }
  for (const r of roles) {
    if (r.kind === 'agent' && r.user) bad(`Role ${r.key}: agent roles cannot have a user; use kind: human for a person seat.`);
    if (r.kind === 'human' && r.user && !isValidEmail(r.user)) bad(`Role ${r.key}: invalid user email.`);
    if (r.allowedCommands.some((c) => !c.trim())) bad(`Role ${r.key}: allowedCommands cannot contain an empty command.`);
  }
  let customAgents: CustomExecutor[] | undefined;
  if (doc.agents?.custom !== undefined) {
    try {
      customAgents = cleanCustomExecutors((doc.agents.custom ?? []).map((a) => ({ ...a, args: a.args ?? [], input: a.input ?? 'stdin' })));
    } catch (e) {
      bad(`agents.custom: ${(e as Error).message}`);
    }
  }
  return {
    companyName: doc.company?.name !== undefined ? doc.company.name.trim() : undefined,
    aiBudget: doc.company?.aiBudget
      ? { ...(doc.company.aiBudget.monthlyCapUsd !== undefined ? { monthlyCapUsd: doc.company.aiBudget.monthlyCapUsd } : {}), ...(doc.company.aiBudget.warnAtUsd !== undefined ? { warnAtUsd: doc.company.aiBudget.warnAtUsd } : {}) }
      : undefined,
    allowedExecutors: doc.company?.policies?.allowedExecutors,
    autonomyLimit: doc.company?.policies?.autonomyLimit,
    departmentKillSwitches: doc.company?.policies?.departmentKillSwitches,
    departments,
    people,
    customAgents,
    roles,
  };
}

/** The full current organization as a config object and YAML text. */
export async function exportOrgConfig(): Promise<{ yaml: string; config: OrgConfigFile }> {
  const db = prisma();
  const [companyName, budget, policies, custom, depts, people, roles] = await Promise.all([
    getSetting<string>('companyName', ''),
    getBudget(),
    getCompanyPolicies(),
    getCustomExecutors(),
    db.department.findMany({ orderBy: [{ sort: 'asc' }, { key: 'asc' }] }),
    db.user.findMany({ include: { memberships: { include: { department: { select: { key: true } } } } }, orderBy: { email: 'asc' } }),
    db.role.findMany({ include: { department: { select: { key: true } } }, orderBy: [{ sort: 'asc' }, { key: 'asc' }] }),
  ]);
  const userEmail = new Map(people.map((u) => [u.id, u.email]));
  const config: OrgConfigFile = {
    version: 1,
    company: {
      name: typeof companyName === 'string' ? companyName : '',
      aiBudget: { monthlyCapUsd: budget.monthlyCapUsd, warnAtUsd: budget.warnAtUsd },
      policies: {
        allowedExecutors: policies.allowedExecutors ? [...policies.allowedExecutors].sort() : null,
        autonomyLimit: policies.autonomyLimit,
        departmentKillSwitches: { ...policies.departmentKillSwitches },
      },
    },
    departments: depts.map((d) => ({ key: d.key, name: d.name, nameAr: d.nameAr, description: d.description, budgetUsd: d.budgetUsd, enabled: d.enabled, sort: d.sort })),
    people: serverMode()
      ? people.map((u) => ({
          email: u.email,
          name: u.name,
          isAdmin: u.isAdmin,
          status: u.status === 'disabled' ? 'disabled' : 'active',
          memberships: u.memberships.map((m) => ({ department: m.department?.key ?? null, level: m.level })).sort((a, b) => `${a.department ?? ''}`.localeCompare(`${b.department ?? ''}`)),
        }))
      : [],
    agents: { custom: custom.map((c) => ({ key: c.key, name: c.name, command: c.command, args: [...c.args], input: c.input })) },
    roles: roles.map((r) => ({
      key: r.key,
      department: r.department.key,
      title: r.title,
      titleAr: r.titleAr,
      level: r.level === 'ceo' || r.level === 'head' ? r.level : 'worker',
      kind: r.kind === 'human' ? 'human' : 'agent',
      user: r.kind === 'human' && r.userId ? userEmail.get(r.userId) ?? null : null,
      reportsTo: r.reportsToKey ?? null,
      executor: r.executor,
      modelRoute: r.modelRoute,
      instructions: r.instructions,
      autonomy: isAutonomyLevel(r.autonomy) ? r.autonomy : 'L1',
      allowedCommands: (() => {
        try {
          const v = r.allowedCommands ? JSON.parse(r.allowedCommands) : [];
          return Array.isArray(v) ? v.map(String) : [];
        } catch {
          return [];
        }
      })(),
      enabled: r.enabled,
      sort: r.sort,
    })),
  };
  const yaml = `# DevContinuity organization configuration (version ${ORG_CONFIG_VERSION})\n# Preview the diff before applying. Keep this file in Git to manage the organization.\n${stringifyYaml(config, { lineWidth: 120 })}`;
  return { yaml, config };
}

interface Prepared {
  preview: ConfigPreview;
  hash: string;
  currentName: string;
  currentBudget: { monthlyCapUsd: number; warnAtUsd: number };
  currentPolicies: CompanyPolicies;
  currentCustom: CustomExecutor[];
}

/**
 * Validates a YAML file against the schema and the current database, resolves references and
 * builds the dry-run diff. Used by both preview and apply.
 */
export async function prepareOrgConfig(yamlText: string): Promise<Prepared> {
  const input = parseOrgConfigYaml(yamlText);
  const hash = crypto.createHash('sha256').update(yamlText).digest('hex');
  const db = prisma();
  const [companyNameRaw, budget, currentPolicies, currentCustomList, existingDepts, existingRoles, existingUsers] = await Promise.all([
    getSetting<string>('companyName', ''),
    getBudget(),
    getCompanyPolicies(),
    getCustomExecutors(),
    db.department.findMany(),
    db.role.findMany(),
    db.user.findMany({ include: { memberships: { include: { department: { select: { key: true } } } } } }),
  ]);
  const currentName = typeof companyNameRaw === 'string' ? companyNameRaw : '';
  if (!serverMode() && input.people.length > 0) bad('People can only be imported in server mode.');
  const customAgents = input.customAgents !== undefined ? input.customAgents : currentCustomList;
  const customKeys = new Set(customAgents.map((c) => c.key));
  const validExecutors = new Set(['api', ...CLI_EXECUTORS, ...[...customKeys].map((k) => `${CUSTOM_PREFIX}${k}`)]);
  const allowedExecutors = input.allowedExecutors !== undefined ? input.allowedExecutors : currentPolicies.allowedExecutors;
  if (allowedExecutors !== null) {
    for (const e of allowedExecutors ?? []) {
      if (!validExecutors.has(e)) bad(`Allowed agent executor "${e}" is not configured.`);
    }
    if (allowedExecutors && allowedExecutors.length === 0) bad('allowedExecutors must contain at least one executor, or be null to allow all.');
  }
  const autonomyLimit = input.autonomyLimit ?? currentPolicies.autonomyLimit;

  const existingDeptByKey = new Map(existingDepts.map((d) => [d.key, d]));
  const existingRoleByKey = new Map(existingRoles.map((r) => [r.key, r]));
  const existingUserByEmail = new Map(existingUsers.map((u) => [u.email.toLowerCase(), u]));
  const existingDeptKeys = new Set(existingDepts.map((d) => d.key));
  const existingRoleKeys = new Set(existingRoles.map((r) => r.key));
  const targetDeptKeys = new Set([...existingDeptKeys, ...input.departments.map((d) => d.key)]);
  const targetRoleKeys = new Set([...existingRoleKeys, ...input.roles.map((r) => r.key)]);
  const targetUserEmails = new Set([...existingUserByEmail.keys(), ...input.people.map((p) => p.email)]);
  const targetPeopleByEmail = new Map(input.people.map((p) => [p.email, p]));

  for (const p of input.people) {
    for (const m of p.memberships) {
      if (m.department !== null && !targetDeptKeys.has(m.department)) bad(`Person ${p.email}: unknown department "${m.department}".`);
    }
  }
  const killSwitches = input.departmentKillSwitches !== undefined ? Object.fromEntries(Object.entries(input.departmentKillSwitches).filter(([, v]) => v === true)) : undefined;
  if (killSwitches) {
    for (const key of Object.keys(killSwitches)) if (!targetDeptKeys.has(key)) bad(`departmentKillSwitches: unknown department "${key}".`);
  }
  for (const r of input.roles) {
    if (!targetDeptKeys.has(r.department)) bad(`Role ${r.key}: unknown department "${r.department}".`);
    if (r.reportsTo !== null && !targetRoleKeys.has(r.reportsTo)) bad(`Role ${r.key}: unknown reportsTo role "${r.reportsTo}".`);
    if (!validExecutors.has(r.executor)) bad(`Role ${r.key}: unknown executor "${r.executor}".`);
    if (r.kind === 'agent' && allowedExecutors !== null && !allowedExecutors.includes(r.executor)) bad(`Role ${r.key}: executor "${r.executor}" is not in company allowedExecutors.`);
    if (autonomyRank(r.autonomy) > autonomyRank(autonomyLimit)) bad(`Role ${r.key}: autonomy ${r.autonomy} exceeds the company limit ${autonomyLimit}.`);
    if (r.kind === 'human' && r.user) {
      if (!targetUserEmails.has(r.user)) bad(`Role ${r.key}: user "${r.user}" is not in people and does not exist.`);
      const merged = targetPeopleByEmail.get(r.user) ?? existingUserByEmail.get(r.user);
      if (merged && merged.status === 'disabled') bad(`Role ${r.key}: user "${r.user}" is disabled.`);
    }
  }
  if (serverMode()) {
    const mergedAdmins = new Set<string>();
    for (const u of existingUsers) {
      if (u.isAdmin && u.status === 'active' && !targetPeopleByEmail.has(u.email.toLowerCase())) mergedAdmins.add(u.id);
    }
    for (const p of input.people) {
      const merged = targetPeopleByEmail.get(p.email);
      if (merged && merged.isAdmin && merged.status === 'active') mergedAdmins.add(p.email);
    }
    const currentAdmins = existingUsers.filter((u) => u.isAdmin && u.status === 'active').length;
    if (currentAdmins > 0 && mergedAdmins.size === 0) bad('At least one active admin is required; keep one active admin in people.');
  }

  const changes: ConfigChange[] = [];
  let unchanged = 0;
  const diffEntity = (entity: ConfigChange['entity'], key: string, actionIfChange: 'create' | 'update', fields: { field: string; from: unknown; to: unknown; force?: boolean }[]) => {
    const diffs = fields.filter((f) => f.force || fmt(f.from) !== fmt(f.to)).map((f) => ({ field: f.field, from: fmt(f.from), to: fmt(f.to) }));
    if (diffs.length) changes.push({ entity, key, action: actionIfChange, changes: diffs });
    else unchanged++;
  };

  if (input.companyName !== undefined) diffEntity('company', 'company', 'update', [{ field: 'name', from: currentName, to: input.companyName }]);
  if (input.aiBudget !== undefined) {
    const targetBudget = { monthlyCapUsd: input.aiBudget.monthlyCapUsd ?? budget.monthlyCapUsd, warnAtUsd: input.aiBudget.warnAtUsd ?? budget.warnAtUsd };
    diffEntity('budget', 'aiBudget', 'update', [
      { field: 'monthlyCapUsd', from: budget.monthlyCapUsd, to: targetBudget.monthlyCapUsd },
      { field: 'warnAtUsd', from: budget.warnAtUsd, to: targetBudget.warnAtUsd },
    ]);
  }
  const policiesChanged = input.allowedExecutors !== undefined || input.autonomyLimit !== undefined || input.departmentKillSwitches !== undefined;
  if (policiesChanged) {
    const pFields: { field: string; from: unknown; to: unknown }[] = [];
    if (input.allowedExecutors !== undefined) {
      const from = currentPolicies.allowedExecutors === null ? null : [...currentPolicies.allowedExecutors].sort();
      const to = allowedExecutors === null ? null : [...(allowedExecutors ?? [])].sort();
      pFields.push({ field: 'allowedExecutors', from: from === null ? 'all' : from, to: to === null ? 'all' : to });
    }
    if (input.autonomyLimit !== undefined) pFields.push({ field: 'autonomyLimit', from: currentPolicies.autonomyLimit, to: autonomyLimit });
    if (killSwitches !== undefined) {
      const fromKeys = Object.keys(currentPolicies.departmentKillSwitches).sort();
      const toKeys = Object.keys(killSwitches).sort();
      pFields.push({ field: 'departmentKillSwitches', from: fromKeys, to: toKeys });
    }
    diffEntity('policy', 'company', 'update', pFields);
  }
  for (const d of input.departments) {
    const cur = existingDeptByKey.get(d.key);
    if (!cur) {
      changes.push({ entity: 'department', key: d.key, action: 'create', changes: [{ field: 'name', from: '', to: d.name }, ...(d.budgetUsd !== null ? [{ field: 'budgetUsd', from: '', to: fmt(d.budgetUsd) }] : [])] });
    } else {
      diffEntity('department', d.key, 'update', [
        { field: 'name', from: cur.name, to: d.name },
        { field: 'nameAr', from: cur.nameAr, to: d.nameAr },
        { field: 'description', from: cur.description ?? '', to: d.description ?? '' },
        { field: 'budgetUsd', from: cur.budgetUsd ?? '', to: d.budgetUsd ?? '' },
        { field: 'enabled', from: cur.enabled, to: d.enabled },
        { field: 'sort', from: cur.sort, to: d.sort },
      ]);
    }
  }
  if (serverMode()) {
    for (const p of input.people) {
      const cur = existingUserByEmail.get(p.email);
      const memberships = (p.memberships ?? []).map((m) => `${m.department ?? 'company'}:${m.level}`).sort().join(', ');
      if (!cur) {
        changes.push({ entity: 'person', key: p.email, action: 'create', changes: [{ field: 'name', from: '', to: p.name }, ...(p.isAdmin ? [{ field: 'isAdmin', from: '', to: 'true' }] : []), { field: 'memberships', from: '', to: memberships }] });
      } else {
        const curMemberships = cur.memberships.map((m) => `${m.department?.key ?? 'company'}:${m.level}`).sort().join(', ');
        diffEntity('person', p.email, 'update', [
          { field: 'name', from: cur.name, to: p.name },
          { field: 'isAdmin', from: cur.isAdmin, to: p.isAdmin },
          { field: 'status', from: cur.status, to: p.status },
          { field: 'memberships', from: curMemberships, to: memberships },
        ]);
      }
    }
  }
  if (input.customAgents !== undefined) {
    const curByKey = new Map(currentCustomList.map((c) => [c.key, c]));
    const targetByKey = new Map(customAgents.map((c) => [c.key, c]));
    for (const a of customAgents) {
      const cur = curByKey.get(a.key);
      if (!cur) changes.push({ entity: 'agent', key: `custom:${a.key}`, action: 'create', changes: [{ field: 'name', from: '', to: a.name }, { field: 'command', from: '', to: a.command }] });
      else if (JSON.stringify(cur) !== JSON.stringify(a)) changes.push({ entity: 'agent', key: `custom:${a.key}`, action: 'update', changes: [{ field: 'definition', from: cur.name, to: a.name }] });
      else unchanged++;
    }
    for (const cur of currentCustomList) if (!targetByKey.has(cur.key)) changes.push({ entity: 'agent', key: `custom:${cur.key}`, action: 'remove', changes: [{ field: 'name', from: cur.name, to: '' }] });
  }
  const existingUserById = new Map(existingUsers.map((u) => [u.id, u.email]));
  for (const r of input.roles) {
    const cur = existingRoleByKey.get(r.key);
    const curUserEmail = cur && cur.kind === 'human' && cur.userId ? existingUserById.get(cur.userId) ?? '' : '';
    if (!cur) {
      changes.push({ entity: 'role', key: r.key, action: 'create', changes: [{ field: 'title', from: '', to: r.title }, { field: 'department', from: '', to: r.department }, ...(r.kind === 'human' ? [{ field: 'user', from: '', to: r.user ?? '' }] : [])] });
    } else {
      const curDeptKey = existingDepts.find((d) => d.id === cur.departmentId)?.key ?? '';
      const curCommands = (() => {
        try {
          const v = cur.allowedCommands ? JSON.parse(cur.allowedCommands) : [];
          return Array.isArray(v) ? v.map(String) : [];
        } catch {
          return [];
        }
      })();
      diffEntity('role', r.key, 'update', [
        { field: 'department', from: curDeptKey, to: r.department },
        { field: 'title', from: cur.title, to: r.title },
        { field: 'titleAr', from: cur.titleAr, to: r.titleAr },
        { field: 'level', from: cur.level, to: r.level },
        { field: 'kind', from: cur.kind, to: r.kind },
        { field: 'user', from: curUserEmail, to: r.user ?? '' },
        { field: 'reportsTo', from: cur.reportsToKey ?? '', to: r.reportsTo ?? '' },
        { field: 'executor', from: cur.executor, to: r.executor },
        { field: 'modelRoute', from: cur.modelRoute, to: r.modelRoute },
        { field: 'instructions', from: cur.instructions, to: r.instructions },
        { field: 'autonomy', from: cur.autonomy, to: r.autonomy },
        { field: 'allowedCommands', from: curCommands, to: r.allowedCommands },
        { field: 'enabled', from: cur.enabled, to: r.enabled },
        { field: 'sort', from: cur.sort, to: r.sort },
      ]);
    }
  }
  const warnings: string[] = [];
  const above = existingRoles.filter((r) => autonomyRank(r.autonomy) > autonomyRank(autonomyLimit)).map((r) => r.key);
  if (above.length) warnings.push(`Roles above the autonomy limit ${autonomyLimit} will be lowered: ${above.slice(0, 20).join(', ')}${above.length > 20 ? '…' : ''}.`);
  const extraDepts = existingDepts.filter((d) => !input.departments.some((x) => x.key === d.key)).map((d) => d.key);
  if (input.departments.length && extraDepts.length) warnings.push(`Departments not in this file are left unchanged: ${extraDepts.slice(0, 20).join(', ')}${extraDepts.length > 20 ? '…' : ''}.`);
  const extraRoles = existingRoles.filter((r) => !input.roles.some((x) => x.key === r.key)).map((r) => r.key);
  if (input.roles.length && extraRoles.length) warnings.push(`Roles not in this file are left unchanged: ${extraRoles.slice(0, 20).join(', ')}${extraRoles.length > 20 ? '…' : ''}.`);

  const summary: ConfigSummary = {
    create: changes.filter((c) => c.action === 'create').length,
    update: changes.filter((c) => c.action === 'update').length,
    remove: changes.filter((c) => c.action === 'remove').length,
    unchanged,
  };
  // The normalized full file (current values filled for omitted sections) is handy for the UI.
  const normalized: OrgConfigFile = {
    version: 1,
    company: {
      name: input.companyName ?? currentName,
      aiBudget: { monthlyCapUsd: input.aiBudget?.monthlyCapUsd ?? budget.monthlyCapUsd, warnAtUsd: input.aiBudget?.warnAtUsd ?? budget.warnAtUsd },
      policies: { allowedExecutors: allowedExecutors === null ? null : allowedExecutors ? [...allowedExecutors].sort() : null, autonomyLimit, departmentKillSwitches: killSwitches ?? currentPolicies.departmentKillSwitches },
    },
    departments: input.departments,
    people: input.people,
    agents: { custom: customAgents },
    roles: input.roles,
  };
  return {
    preview: { hash, summary, changes, warnings, normalized },
    hash,
    currentName,
    currentBudget: budget,
    currentPolicies,
    currentCustom: currentCustomList,
  };
}

export async function previewOrgConfig(yamlText: string): Promise<ConfigPreview> {
  return (await prepareOrgConfig(yamlText)).preview;
}

export async function applyOrgConfig(yamlText: string, expectedHash: unknown): Promise<{ hash: string; summary: ConfigSummary; applied: { departments: number; people: number; roles: number }; changedRoles: number; warnings: string[] }> {
  const prepared = await prepareOrgConfig(yamlText);
  if (typeof expectedHash !== 'string' || expectedHash !== prepared.hash) {
    throw Object.assign(new Error('The preview is missing or out of date. Run Preview again before applying.'), { status: 409 });
  }
  if (prepared.preview.summary.create + prepared.preview.summary.update + prepared.preview.summary.remove === 0) {
    return { hash: prepared.hash, summary: prepared.preview.summary, applied: { departments: 0, people: 0, roles: 0 }, changedRoles: 0, warnings: prepared.preview.warnings };
  }
  const input = parseOrgConfigYaml(yamlText);
  const customAgents = input.customAgents !== undefined ? input.customAgents : prepared.currentCustom;
  const allowedExecutors = input.allowedExecutors !== undefined ? input.allowedExecutors : prepared.currentPolicies.allowedExecutors;
  const autonomyLimit = input.autonomyLimit ?? prepared.currentPolicies.autonomyLimit;
  const killSwitches = input.departmentKillSwitches !== undefined ? Object.fromEntries(Object.entries(input.departmentKillSwitches).filter(([, v]) => v === true)) : prepared.currentPolicies.departmentKillSwitches;
  const budget = { monthlyCapUsd: input.aiBudget?.monthlyCapUsd ?? prepared.currentBudget.monthlyCapUsd, warnAtUsd: input.aiBudget?.warnAtUsd ?? prepared.currentBudget.warnAtUsd };
  const companyName = input.companyName ?? prepared.currentName;
  const db = prisma();
  let changedRoles = 0;
  await db.$transaction(async (tx) => {
    const putSetting = async (key: string, value: unknown) => {
      const v = JSON.stringify(value);
      await tx.setting.upsert({ where: { key }, create: { key, value: v }, update: { value: v } });
    };
    if (input.companyName !== undefined) await putSetting('companyName', companyName);
    if (input.aiBudget !== undefined) await putSetting('budget', budget);
    if (input.allowedExecutors !== undefined) await putSetting(POLICY_KEYS.allowedExecutors, allowedExecutors);
    if (input.autonomyLimit !== undefined) await putSetting(POLICY_KEYS.autonomyLimit, autonomyLimit);
    if (input.departmentKillSwitches !== undefined) await putSetting(POLICY_KEYS.departmentKillSwitches, killSwitches);
    if (input.customAgents !== undefined) await putSetting('customExecutors', customAgents);

    const deptIdByKey = new Map<string, string>();
    for (const d of await tx.department.findMany({ select: { id: true, key: true } })) deptIdByKey.set(d.key, d.id);
    for (const d of input.departments) {
      const row = await tx.department.upsert({
        where: { key: d.key },
        create: { key: d.key, name: d.name, nameAr: d.nameAr, description: d.description, budgetUsd: d.budgetUsd, enabled: d.enabled, sort: d.sort },
        update: { name: d.name, nameAr: d.nameAr, description: d.description, budgetUsd: d.budgetUsd, enabled: d.enabled, sort: d.sort },
      });
      deptIdByKey.set(d.key, row.id);
    }
    const userIdByEmail = new Map<string, string>();
    const userStatusByEmail = new Map<string, string>();
    for (const u of await tx.user.findMany({ select: { id: true, email: true, status: true } })) {
      userIdByEmail.set(u.email.toLowerCase(), u.id);
      userStatusByEmail.set(u.email.toLowerCase(), u.status);
    }
    if (serverMode()) {
      for (const p of input.people) {
        let userId = userIdByEmail.get(p.email);
        if (!userId) {
          const created = await tx.user.create({ data: { email: p.email, name: p.name, isAdmin: p.isAdmin, status: p.status } });
          userId = created.id;
          userIdByEmail.set(p.email, userId);
        } else {
          await tx.user.update({ where: { id: userId }, data: { name: p.name, isAdmin: p.isAdmin, status: p.status } });
          if (p.status === 'disabled') await tx.userSession.deleteMany({ where: { userId } });
        }
        userStatusByEmail.set(p.email, p.status);
        const existingMemberships = await tx.membership.findMany({ where: { userId }, include: { department: { select: { key: true } } } });
        const targetByKey = new Map<string, { departmentId: string | null; level: string }>();
        for (const m of p.memberships) {
          const deptId = m.department ? deptIdByKey.get(m.department) ?? null : null;
          targetByKey.set(deptId ?? '__company__', { departmentId: deptId, level: m.level });
        }
        for (const cur of existingMemberships) {
          const k = cur.departmentId ?? '__company__';
          const target = targetByKey.get(k);
          if (!target) await tx.membership.delete({ where: { id: cur.id } });
          else if (cur.level !== target.level) await tx.membership.update({ where: { id: cur.id }, data: { level: target.level } });
          targetByKey.delete(k);
        }
        for (const target of targetByKey.values()) await tx.membership.create({ data: { userId, departmentId: target.departmentId, level: target.level } });
      }
    }
    for (const r of input.roles) {
      const departmentId = deptIdByKey.get(r.department);
      if (!departmentId) bad(`Role ${r.key}: unknown department "${r.department}".`);
      let userId: string | null = null;
      if (r.kind === 'human' && r.user) {
        userId = userIdByEmail.get(r.user) ?? null;
        if (!userId) bad(`Role ${r.key}: user "${r.user}" does not exist.`);
        if (userStatusByEmail.get(r.user) === 'disabled') bad(`Role ${r.key}: user "${r.user}" is disabled.`);
      }
      const data = {
        departmentId,
        title: r.title,
        titleAr: r.titleAr,
        level: r.level,
        kind: r.kind,
        userId,
        reportsToKey: r.reportsTo,
        executor: r.kind === 'human' ? 'api' : r.executor,
        modelRoute: r.modelRoute,
        instructions: r.instructions,
        autonomy: effectiveAutonomy(r.autonomy, autonomyLimit),
        allowedCommands: r.allowedCommands.length ? JSON.stringify(r.allowedCommands) : null,
        enabled: r.enabled,
        sort: r.sort,
      };
      await tx.role.upsert({ where: { key: r.key }, create: { key: r.key, ...data }, update: data });
    }
    const allRoles = await tx.role.findMany({ select: { id: true, autonomy: true } });
    for (const r of allRoles) {
      const clamped = clampAutonomy(r.autonomy, autonomyLimit);
      if (clamped !== r.autonomy) {
        await tx.role.update({ where: { id: r.id }, data: { autonomy: clamped } });
        changedRoles++;
      }
    }
  });
  return {
    hash: prepared.hash,
    summary: prepared.preview.summary,
    applied: { departments: input.departments.length, people: input.people.length, roles: input.roles.length },
    changedRoles,
    warnings: prepared.preview.warnings,
  };
}
