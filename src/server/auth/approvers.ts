import { prisma } from '../db';

export interface ApproverInput {
  /** Explicit approver chosen by the caller (or an order form). */
  namedUserId?: string | null;
  /** The role that raised the decision; in Phase 5 a human seat has a linked userId. */
  fromRoleKey?: string | null;
  departmentId?: string | null;
  departmentKey?: string | null;
}

/**
 * Routes a DecisionRequest to one person:
 *  1. the named approver, if given and active;
 *  2. the human linked to the role (Role.userId, when the role is a human seat);
 *  3. the department head: an active user with a "manager" membership in that department
 *     (a company-wide manager counts), preferring a department-specific manager;
 *  4. otherwise null = admins answer ("else to admins").
 */
export async function resolveApprover(input: ApproverInput): Promise<string | null> {
  const db = prisma();
  if (input.namedUserId) {
    const named = await db.user.findFirst({ where: { id: input.namedUserId, status: 'active' }, select: { id: true } });
    if (named) return named.id;
  }
  const role = input.fromRoleKey ? (await db.role.findUnique({ where: { key: input.fromRoleKey } })) as ({ id: string; departmentId: string; userId?: string | null } | null) : null;
  if (role && typeof role.userId === 'string' && role.userId) {
    const linked = await db.user.findFirst({ where: { id: role.userId, status: 'active' }, select: { id: true } });
    if (linked) return linked.id;
  }
  let departmentId = typeof input.departmentId === 'string' && input.departmentId ? input.departmentId : null;
  if (!departmentId && input.departmentKey) {
    const dept = await db.department.findUnique({ where: { key: input.departmentKey }, select: { id: true } });
    departmentId = dept?.id ?? null;
  }
  if (!departmentId && role) departmentId = role.departmentId;
  if (!departmentId) return null;
  const managers = await db.membership.findMany({
    where: {
      level: 'manager',
      OR: [{ departmentId }, { departmentId: null }],
      user: { status: 'active' },
    },
    orderBy: { createdAt: 'asc' },
    select: { userId: true, departmentId: true },
  });
  const specific = managers.find((m) => m.departmentId === departmentId);
  return specific?.userId ?? managers[0]?.userId ?? null;
}
