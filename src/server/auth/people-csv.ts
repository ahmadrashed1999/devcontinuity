import { prisma } from '../db';
import { isValidEmail, normalizeEmail } from './users';

/**
 * Phase 6: import people from a CSV file (name, email, department, title, manager).
 * Each person gets an account (or links an existing active one), a membership in their department
 * and a human seat (Role.kind = human) so they appear in the Virtual Office and receive inbox work.
 */

export const CSV_COLUMNS = ['name', 'email', 'department', 'title', 'manager'] as const;
export const CSV_MAX_BYTES = 1_000_000;
export const CSV_MAX_ROWS = 2000;

export interface ParsedCsv {
  headers: string[];
  rows: Record<string, string>[];
}

/** Small RFC-4180-style CSV reader: quoted fields, escaped quotes, commas and newlines in quotes. */
export function parseCsv(text: string): ParsedCsv {
  const src = text.replace(/^\uFEFF/, '');
  if (src.length > CSV_MAX_BYTES) throw Object.assign(new Error('The CSV file is too large (max 1 MB).'), { status: 400 });
  const table: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((c) => c.trim() !== '')) table.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((c) => c.trim() !== '')) table.push(row);
  if (inQuotes) throw Object.assign(new Error('The CSV has an unclosed quote.'), { status: 400 });
  if (!table.length) throw Object.assign(new Error('The CSV file is empty.'), { status: 400 });
  const headers = table[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  if (!headers.includes('name') || !headers.includes('email')) {
    throw Object.assign(new Error(`The CSV needs a header row with at least: ${CSV_COLUMNS.join(', ')}.`), { status: 400 });
  }
  const rows = table.slice(1).map((cells) => {
    const r: Record<string, string> = {};
    headers.forEach((h, i) => {
      if (h) r[h] = (cells[i] ?? '').trim();
    });
    return r;
  });
  if (rows.length > CSV_MAX_ROWS) throw Object.assign(new Error(`Too many rows (max ${CSV_MAX_ROWS}).`), { status: 400 });
  return { headers, rows };
}

export interface CsvImportRow {
  row: number;
  email: string;
  name: string;
  department: string;
  title: string;
  manager: string | null;
  action: 'create' | 'update' | 'unchanged' | 'error';
  roleKey: string | null;
  roleTitle: string | null;
  userExists: boolean;
  errors: string[];
  warnings: string[];
}

export interface CsvImportResult {
  ok: boolean;
  dryRun: boolean;
  total: number;
  valid: number;
  errors: number;
  createdUsers: number;
  createdRoles: number;
  updatedRoles: number;
  createdDepartments: number;
  rows: CsvImportRow[];
}

function slugPart(s: string, max = 32): string {
  const cleaned = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, max);
  return cleaned || 'person';
}

function uniqueKey(base: string, taken: Set<string>): string {
  let key = base.slice(0, 40);
  if (key.length < 2) key = `${key}_x`;
  let candidate = key;
  let n = 2;
  while (taken.has(candidate)) {
    const suffix = `_${n++}`;
    candidate = `${key.slice(0, 40 - suffix.length)}${suffix}`;
  }
  taken.add(candidate);
  return candidate;
}

interface PlannedDepartment {
  key: string;
  name: string;
  exists: boolean;
}

export async function importPeopleCsv(input: { csv: string; dryRun?: boolean }): Promise<CsvImportResult> {
  const parsed = parseCsv(input.csv);
  const db = prisma();
  const [departments, roles, users] = await Promise.all([
    db.department.findMany({ select: { id: true, key: true, name: true, nameAr: true } }),
    db.role.findMany({ select: { id: true, key: true, userId: true, departmentId: true, title: true, kind: true, reportsToKey: true } }),
    db.user.findMany({ select: { id: true, email: true, name: true, status: true, memberships: { select: { departmentId: true } } } }),
  ]);
  const deptByKey = new Map(departments.map((d) => [d.key, d]));
  const deptByLabel = new Map<string, typeof departments[number]>();
  for (const d of departments) {
    for (const label of [d.key, d.name, d.nameAr]) deptByLabel.set(label.trim().toLowerCase(), d);
  }
  const humanRoleByUserDept = new Map<string, typeof roles[number]>();
  for (const r of roles) if (r.kind === 'human' && r.userId) humanRoleByUserDept.set(`${r.userId}:${r.departmentId}`, r);
  const userByEmail = new Map(users.map((u) => [u.email.toLowerCase(), u]));

  const takenRoleKeys = new Set(roles.map((r) => r.key));
  const takenDeptKeys = new Set(departments.map((d) => d.key));
  const plannedDepts = new Map<string, PlannedDepartment>();
  const seenEmails = new Set<string>();
  const rows: CsvImportRow[] = [];
  const plans: {
    row: CsvImportRow;
    email: string;
    name: string;
    deptKey: string;
    deptId: string | null;
    deptName: string;
    title: string;
    userAction: 'create' | 'existing';
    existingUser?: typeof users[number];
    roleAction: 'create' | 'update' | 'unchanged';
    existingRole?: typeof roles[number];
    managerRaw: string;
    managerUserId?: string;
    addMembership: boolean;
  }[] = [];

  for (let i = 0; i < parsed.rows.length; i++) {
    const r = parsed.rows[i];
    const rowNum = i + 2;
    const email = normalizeEmail(r.email ?? '');
    const name = (r.name ?? '').trim();
    const departmentRaw = (r.department ?? '').trim();
    const title = (r.title ?? '').trim();
    const managerRaw = (r.manager ?? '').trim();
    const errors: string[] = [];
    const warnings: string[] = [];
    if (!name) errors.push('Name is required.');
    if (name.length > 120) errors.push('Name is too long (max 120).');
    if (!email || !isValidEmail(email)) errors.push('Enter a valid email address.');
    if (email.length > 254) errors.push('Email is too long.');
    if (!departmentRaw) errors.push('Department is required.');
    if (departmentRaw.length > 120) errors.push('Department is too long.');
    if (!title) errors.push('Title is required.');
    if (title.length > 120) errors.push('Title is too long.');
    if (managerRaw.length > 254) errors.push('Manager is too long.');
    if (email && seenEmails.has(email)) errors.push('Duplicate email in this CSV.');
    if (email) seenEmails.add(email);

    let deptKey = '';
    let deptId: string | null = null;
    let deptName = departmentRaw;
    if (departmentRaw) {
      const dept = deptByLabel.get(departmentRaw.toLowerCase());
      if (!dept && plannedDepts.has(departmentRaw.toLowerCase())) {
        const pd = plannedDepts.get(departmentRaw.toLowerCase())!;
        deptKey = pd.key;
        deptName = pd.name;
      } else if (dept) {
        deptKey = dept.key;
        deptId = dept.id;
        deptName = dept.name;
      } else {
        deptKey = uniqueKey(`dept_${slugPart(departmentRaw, 30)}`, takenDeptKeys);
        plannedDepts.set(departmentRaw.toLowerCase(), { key: deptKey, name: departmentRaw, exists: false });
        deptName = departmentRaw;
      }
    }

    const existingUser = email ? userByEmail.get(email) : undefined;
    if (existingUser && existingUser.status !== 'active') errors.push('This user is disabled; enable them in People first.');
    const existingRole = existingUser && deptId ? humanRoleByUserDept.get(`${existingUser.id}:${deptId}`) : undefined;
    let roleKey: string | null = existingRole?.key ?? null;
    let roleAction: 'create' | 'update' | 'unchanged' = 'create';
    if (existingRole) {
      roleAction = existingRole.title !== title ? 'update' : 'unchanged';
    } else if (email) {
      roleKey = uniqueKey(`person_${slugPart(email.split('@')[0] || name, 32)}`, takenRoleKeys);
    }
    const plannedNewDept = !!deptKey && !deptByKey.has(deptKey);
    const addMembership = !existingUser || plannedNewDept || (!!deptId && !existingUser.memberships.some((m) => m.departmentId === deptId));

    const row: CsvImportRow = {
      row: rowNum,
      email,
      name,
      department: deptName,
      title,
      manager: managerRaw || null,
      action: errors.length ? 'error' : roleAction,
      roleKey,
      roleTitle: title || null,
      userExists: !!existingUser,
      errors,
      warnings,
    };
    rows.push(row);
    if (!errors.length) {
      plans.push({
        row,
        email,
        name,
        deptKey,
        deptId,
        deptName,
        title,
        userAction: existingUser ? 'existing' : 'create',
        existingUser,
        roleAction,
        existingRole,
        managerRaw,
        addMembership,
      });
    }
  }

  // Resolve managers after every row has a planned user/role.
  const planByEmail = new Map(plans.map((p) => [p.email, p]));
  const planByName = new Map<string, (typeof plans)[number][]>();
  for (const p of plans) {
    const k = p.name.toLowerCase();
    planByName.set(k, [...(planByName.get(k) ?? []), p]);
  }
  for (const p of plans) {
    if (!p.managerRaw) continue;
    const m = p.managerRaw.toLowerCase();
    let managerUserId: string | undefined;
    let managerRoleKey: string | null = null;
    const byEmail = planByEmail.get(m) ?? plans.find((x) => x.email === normalizeEmail(p.managerRaw));
    if (byEmail) {
      if (byEmail === p) {
        p.row.errors.push('A person cannot be their own manager.');
        p.row.action = 'error';
        continue;
      }
      managerUserId = byEmail.existingUser?.id;
      managerRoleKey = byEmail.row.roleKey;
    } else {
      const existing = userByEmail.get(normalizeEmail(p.managerRaw));
      if (existing && existing.status === 'active') {
        managerUserId = existing.id;
      } else {
        const matches = planByName.get(m) ?? [];
        if (matches.length === 1) {
          managerUserId = matches[0].existingUser?.id;
          managerRoleKey = matches[0].row.roleKey;
        } else if (matches.length > 1) {
          p.row.errors.push(`Manager "${p.managerRaw}" matches more than one person; use their email.`);
          p.row.action = 'error';
          continue;
        } else {
          const existingByName = users.filter((u) => u.status === 'active' && u.name.toLowerCase() === m);
          if (existingByName.length === 1) managerUserId = existingByName[0].id;
        }
      }
    }
    if (!managerUserId && !managerRoleKey) {
      p.row.errors.push(`Manager not found: ${p.managerRaw}.`);
      p.row.action = 'error';
      continue;
    }
    if (!managerRoleKey) {
      if (managerUserId) {
        const role = roles.find((r) => r.kind === 'human' && r.userId === managerUserId);
        managerRoleKey = role?.key ?? null;
      }
      // Usually the admin doing the import: they have an account but no seat. Import the person anyway.
      if (!managerRoleKey) p.row.warnings.push(`Manager ${p.managerRaw} has no seat in the office yet, so no reporting line is set. Give them a seat, then import again to link it.`);
    }
    p.managerUserId = managerUserId;
    // Stash the resolved manager role key on the plan row for apply; compare against existing role.
    (p as typeof p & { managerRoleKey?: string }).managerRoleKey = managerRoleKey ?? undefined;
    if (p.existingRole) {
      p.roleAction = p.existingRole.title !== p.title || p.existingRole.reportsToKey !== managerRoleKey ? 'update' : 'unchanged';
    } else {
      p.roleAction = 'create';
    }
    p.row.action = p.roleAction;
  }

  const errorCount = rows.filter((r) => r.action === 'error' || r.errors.length > 0).length;
  const valid = rows.length - errorCount;
  const base: CsvImportResult = {
    ok: errorCount === 0,
    dryRun: !!input.dryRun,
    total: rows.length,
    valid,
    errors: errorCount,
    createdUsers: 0,
    createdRoles: 0,
    updatedRoles: 0,
    createdDepartments: 0,
    rows,
  };
  if (input.dryRun || errorCount > 0) return base;

  const result: CsvImportResult = { ...base };
  await db.$transaction(async (tx) => {
    const deptIdByKey = new Map<string, string>();
    for (const d of departments) deptIdByKey.set(d.key, d.id);
    for (const [label, pd] of plannedDepts) {
      const created = await tx.department.create({ data: { key: pd.key, name: pd.name, nameAr: pd.name, description: 'Imported from CSV', sort: 500 } });
      deptIdByKey.set(pd.key, created.id);
      plannedDepts.set(label, { ...pd, exists: true });
      result.createdDepartments++;
    }
    const userIdByEmail = new Map<string, string>();
    for (const u of users) userIdByEmail.set(u.email.toLowerCase(), u.id);
    const roleKeyByUserDept = new Map<string, string>();
    for (const r of roles) if (r.kind === 'human' && r.userId) roleKeyByUserDept.set(`${r.userId}:${r.departmentId}`, r.key);
    for (const p of plans) {
      const deptId = deptIdByKey.get(p.deptKey)!;
      p.deptId = deptId;
      let userId = userIdByEmail.get(p.email);
      if (!userId) {
        const created = await tx.user.create({ data: { email: p.email, name: p.name, status: 'active' } });
        userId = created.id;
        userIdByEmail.set(p.email, userId);
        result.createdUsers++;
      }
      p.existingUser = { ...(p.existingUser ?? { id: userId, email: p.email, name: p.name, status: 'active', memberships: [] }), id: userId };
      if (p.addMembership) {
        const exists = p.existingUser?.memberships?.some((m) => m.departmentId === deptId) || (await tx.membership.findFirst({ where: { userId, departmentId: deptId }, select: { id: true } }));
        if (!exists) await tx.membership.create({ data: { userId, departmentId: deptId, level: 'member' } });
      }
    }
    // Create/update roles, then set manager reporting lines.
    for (const p of plans) {
      const deptId = p.deptId!;
      const userId = userIdByEmail.get(p.email)!;
      const managerRoleKey = (p as typeof p & { managerRoleKey?: string }).managerRoleKey ?? null;
      if (p.roleAction === 'unchanged' && p.existingRole) {
        roleKeyByUserDept.set(`${userId}:${deptId}`, p.existingRole.key);
        continue;
      }
      if (p.existingRole) {
        await tx.role.update({ where: { id: p.existingRole.id }, data: { title: p.title, titleAr: p.title, reportsToKey: managerRoleKey ?? p.existingRole.reportsToKey } });
        roleKeyByUserDept.set(`${userId}:${deptId}`, p.existingRole.key);
        result.updatedRoles++;
      } else {
        const key = p.row.roleKey!;
        await tx.role.create({
          data: {
            key,
            departmentId: deptId,
            title: p.title,
            titleAr: p.title,
            level: 'worker',
            kind: 'human',
            userId,
            reportsToKey: managerRoleKey,
            executor: 'api',
            modelRoute: 'worker',
            instructions: `Human seat for ${p.name} (${p.title}). Work assigned to this seat waits in their inbox.`,
            autonomy: 'L1',
            sort: 500,
          },
        });
        roleKeyByUserDept.set(`${userId}:${deptId}`, key);
        result.createdRoles++;
      }
    }
  });
  return result;
}
