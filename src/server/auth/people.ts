import { prisma } from '../db';
import { ACCESS_LEVELS, isAccessLevel } from './permissions';
import { isValidEmail, normalizeEmail } from './users';

export const USER_STATUSES = ['active', 'disabled'] as const;

function bad(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

export interface MembershipInput {
  departmentId?: unknown;
  level?: unknown;
}

export interface PeopleUserView {
  id: string;
  email: string;
  name: string;
  status: string;
  isAdmin: boolean;
  createdAt: Date;
  lastSeenAt: Date | null;
  memberships: { id: string; departmentId: string | null; departmentName: string | null; departmentKey: string | null; level: string; createdAt: Date }[];
}

const userPersonInclude = {
  memberships: {
    orderBy: { createdAt: 'asc' as const },
    include: { department: { select: { id: true, key: true, name: true } } },
  },
};

type PersonRow = NonNullable<Awaited<ReturnType<typeof findPerson>>>;

async function findPerson(id: string) {
  return prisma().user.findUnique({ where: { id }, include: userPersonInclude });
}

function personView(u: PersonRow): PeopleUserView {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    status: u.status,
    isAdmin: u.isAdmin,
    createdAt: u.createdAt,
    lastSeenAt: u.lastSeenAt,
    memberships: u.memberships.map((m) => ({
      id: m.id,
      departmentId: m.departmentId,
      departmentName: m.department?.name ?? null,
      departmentKey: m.department?.key ?? null,
      level: m.level,
      createdAt: m.createdAt,
    })),
  };
}

export async function listPeople(): Promise<{ users: PeopleUserView[]; departments: { id: string; key: string; name: string; nameAr: string }[]; levels: readonly string[] }> {
  const db = prisma();
  const [users, departments] = await Promise.all([
    db.user.findMany({ include: userPersonInclude, orderBy: [{ email: 'asc' }] }),
    db.department.findMany({ select: { id: true, key: true, name: true, nameAr: true }, orderBy: [{ sort: 'asc' }, { name: 'asc' }] }),
  ]);
  return { users: users.map(personView), departments, levels: ACCESS_LEVELS };
}

function cleanMemberships(raw: unknown): { departmentId: string | null; level: string }[] {
  if (raw === undefined) return [{ departmentId: null, level: 'viewer' }];
  if (!Array.isArray(raw) || raw.length > 100) bad('memberships must be a list of up to 100 entries.');
  const seen = new Set<string>();
  return raw.map((m) => {
    const o = (m ?? {}) as MembershipInput;
    const departmentId = typeof o.departmentId === 'string' && o.departmentId.trim() ? o.departmentId.trim() : null;
    if (o.departmentId !== undefined && o.departmentId !== null && typeof o.departmentId !== 'string') bad('Invalid department.');
    const level = String(o.level ?? 'viewer');
    if (!isAccessLevel(level)) bad(`level must be one of: ${ACCESS_LEVELS.join(', ')}.`);
    const key = departmentId ?? '__company__';
    if (seen.has(key)) bad('Duplicate membership for the same department.');
    seen.add(key);
    return { departmentId, level };
  });
}

async function assertDepartmentsExist(ids: string[]) {
  if (!ids.length) return;
  const found = await prisma().department.count({ where: { id: { in: ids } } });
  if (found !== ids.length) bad('Unknown department.');
}

export async function inviteUser(raw: Record<string, unknown>): Promise<PeopleUserView> {
  const email = normalizeEmail(raw.email);
  if (!isValidEmail(email)) bad('Enter a valid email address.');
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 120) : email.slice(0, email.indexOf('@'));
  const isAdmin = raw.isAdmin === true;
  const memberships = raw.memberships === undefined && isAdmin ? [{ departmentId: null, level: 'admin' }] : cleanMemberships(raw.memberships);
  const db = prisma();
  if (await db.user.findUnique({ where: { email } })) bad('A user with this email already exists.', 409);
  await assertDepartmentsExist(memberships.map((m) => m.departmentId).filter((x): x is string => !!x));
  const created = await db.$transaction(async (tx) => {
    const user = await tx.user.create({ data: { email, name, isAdmin, status: 'active' } });
    for (const m of memberships) await tx.membership.create({ data: { userId: user.id, departmentId: m.departmentId, level: m.level } });
    return tx.user.findUniqueOrThrow({ where: { id: user.id }, include: userPersonInclude });
  });
  return personView(created);
}

export async function updatePerson(id: string, raw: Record<string, unknown>): Promise<PeopleUserView> {
  const db = prisma();
  const target = await findPerson(id);
  if (!target) bad('User not found.', 404);
  const data: { name?: string; status?: string; isAdmin?: boolean } = {};
  if (typeof raw.name === 'string') {
    const name = raw.name.trim().slice(0, 120);
    if (!name) bad('Name cannot be empty.');
    data.name = name;
  }
  if (typeof raw.isAdmin === 'boolean') data.isAdmin = raw.isAdmin;
  if (raw.status !== undefined) {
    if (!(USER_STATUSES as readonly string[]).includes(String(raw.status))) bad('status must be active or disabled.');
    data.status = String(raw.status);
  }
  const losesAdmin = target.isAdmin && (data.isAdmin === false || data.status === 'disabled');
  if (losesAdmin) {
    const others = await db.user.count({ where: { isAdmin: true, status: 'active', id: { not: id } } });
    if (others < 1) bad('At least one active admin is required.');
  }
  const updated = await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id }, data });
    if (data.status === 'disabled') await tx.userSession.deleteMany({ where: { userId: id } });
    return tx.user.findUniqueOrThrow({ where: { id }, include: userPersonInclude });
  });
  return personView(updated);
}

export async function addMembership(userId: string, raw: Record<string, unknown>) {
  const db = prisma();
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!user) bad('User not found.', 404);
  const departmentId = typeof raw.departmentId === 'string' && raw.departmentId.trim() ? raw.departmentId.trim() : null;
  if (raw.departmentId !== undefined && raw.departmentId !== null && typeof raw.departmentId !== 'string') bad('Invalid department.');
  if (departmentId) {
    const dept = await db.department.findUnique({ where: { id: departmentId }, select: { id: true } });
    if (!dept) bad('Unknown department.');
  }
  const level = String(raw.level ?? 'viewer');
  if (!isAccessLevel(level)) bad(`level must be one of: ${ACCESS_LEVELS.join(', ')}.`);
  const existing = await db.membership.findFirst({ where: { userId, departmentId } });
  if (existing) bad('That membership already exists.', 409);
  return db.membership.create({ data: { userId, departmentId, level }, include: { department: { select: { key: true, name: true } } } });
}

export async function updateMembership(id: string, raw: Record<string, unknown>) {
  const level = String(raw.level ?? '');
  if (!isAccessLevel(level)) bad(`level must be one of: ${ACCESS_LEVELS.join(', ')}.`);
  const existing = await prisma().membership.findUnique({ where: { id }, select: { id: true } });
  if (!existing) bad('Membership not found.', 404);
  return prisma().membership.update({ where: { id }, data: { level }, include: { department: { select: { key: true, name: true } } } });
}

export async function removeMembership(id: string): Promise<void> {
  const existing = await prisma().membership.findUnique({ where: { id }, select: { id: true } });
  if (!existing) bad('Membership not found.', 404);
  await prisma().membership.delete({ where: { id } });
}
