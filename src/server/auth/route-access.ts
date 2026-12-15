import type { NextRequest } from 'next/server';
import { prisma } from '../db';

/** Helpers that resolve the department of a department-scoped route centrally, from the path or body. */

async function bodyOf(req: NextRequest): Promise<Record<string, unknown>> {
  try {
    const b = await req.clone().json();
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function departmentOfRoleKey(roleKey: unknown): Promise<string | null> {
  if (typeof roleKey !== 'string' || !roleKey) return null;
  const role = await prisma().role.findUnique({ where: { key: roleKey }, select: { departmentId: true } });
  return role?.departmentId ?? null;
}

export async function departmentOfRoleId(id: unknown): Promise<string | null> {
  if (typeof id !== 'string' || !id) return null;
  const role = await prisma().role.findUnique({ where: { id }, select: { departmentId: true } });
  return role?.departmentId ?? null;
}

export async function departmentOfWorkItem(id: unknown): Promise<string | null> {
  if (typeof id !== 'string' || !id) return null;
  const item = await prisma().workItem.findUnique({ where: { id }, select: { departmentId: true } });
  return item?.departmentId ?? null;
}

/** Resolves a department from request body fields: departmentId (id) or departmentKey (key). */
export async function departmentOfBody(req: NextRequest): Promise<string | null> {
  const b = await bodyOf(req);
  if (typeof b.departmentId === 'string' && b.departmentId.trim()) return b.departmentId.trim();
  if (typeof b.departmentKey === 'string' && b.departmentKey.trim()) {
    const dept = await prisma().department.findUnique({ where: { key: b.departmentKey.trim() }, select: { id: true } });
    return dept?.id ?? null;
  }
  return null;
}

export const departmentFromPathId = (_req: NextRequest, m: string[]): string | null => m[0] || null;
export const departmentFromRoleKey = (_req: NextRequest, m: string[]): Promise<string | null> => departmentOfRoleKey(m[0]);
export const departmentFromRoleId = (_req: NextRequest, m: string[]): Promise<string | null> => departmentOfRoleId(m[0]);
export const departmentFromWorkItem = (_req: NextRequest, m: string[]): Promise<string | null> => departmentOfWorkItem(m[0]);
export const departmentFromBody = (req: NextRequest): Promise<string | null> => departmentOfBody(req);
