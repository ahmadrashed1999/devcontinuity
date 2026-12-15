import type { NextRequest } from 'next/server';
import { audit } from '../audit';
import { currentActor } from '../auth/context';
import { serverMode } from '../config';
import { addMembership, inviteUser, listPeople, removeMembership, updateMembership, updatePerson } from '../auth/people';
import { createApiToken, listApiTokens, revokeApiToken } from '../auth/tokens';
import { importPeopleCsv } from '../auth/people-csv';
import { prisma } from '../db';
import { getRetention, setRetention } from '../retention';
import { deleteUserData, exportUserData } from '../user-data';
import type { Route } from './routes';

const json = (data: unknown, status = 200) => Response.json(data, { status });
async function body(req: NextRequest): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
function needServer() {
  if (!serverMode()) throw Object.assign(new Error('This is only available in server mode.'), { status: 400 });
}

export const peopleRoutes: Route[] = [
  // Active people for assigning human seats (any signed-in member may see the directory).
  ['GET', 'people/directory', async () => {
    if (!serverMode()) return json({ users: [] });
    const users = await prisma().user.findMany({ where: { status: 'active' }, orderBy: { name: 'asc' }, select: { id: true, name: true, email: true } });
    return json({ users });
  }, { action: 'read' }],
  // ---------- People (company admins) ----------
  ['GET', 'people', async () => {
    needServer();
    return json(await listPeople());
  }, { action: 'people' }],
  ['POST', 'people/import', async (req) => {
    needServer();
    const b = await body(req);
    const csv = typeof b.csv === 'string' ? b.csv : '';
    if (!csv.trim()) throw Object.assign(new Error('Upload a CSV file with name, email, department, title and manager columns.'), { status: 400 });
    const dryRun = b.dryRun === true;
    const result = await importPeopleCsv({ csv, dryRun });
    if (!dryRun && result.ok) {
      await audit('owner', 'people.import', null, {
        total: result.total,
        createdUsers: result.createdUsers,
        createdRoles: result.createdRoles,
        updatedRoles: result.updatedRoles,
        createdDepartments: result.createdDepartments,
      });
    }
    return json(result);
  }, { action: 'people' }],
  ['POST', 'people/invite', async (req) => {
    needServer();
    const b = await body(req);
    const user = await inviteUser(b);
    await audit('owner', 'people.invite', user.id, { email: user.email, isAdmin: user.isAdmin, memberships: user.memberships.map((m) => ({ departmentId: m.departmentId, level: m.level })) });
    return json(user, 201);
  }, { action: 'people' }],
  ['PATCH', 'people/users/:id', async (req, [id]) => {
    needServer();
    const b = await body(req);
    const user = await updatePerson(id, b);
    await audit('owner', 'people.update', id, { name: b.name !== undefined ? true : undefined, isAdmin: b.isAdmin, status: b.status });
    return json(user);
  }, { action: 'people' }],
  // Per-person data export (a ZIP of everything about them) and erasure.
  ['GET', 'people/users/:id/export', async (_req, [id]) => {
    needServer();
    const { fileName, bytes } = await exportUserData(id);
    return new Response(new Uint8Array(bytes), { headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${fileName}"`, 'cache-control': 'no-store' } });
  }, { action: 'people' }],
  ['DELETE', 'people/users/:id', async (_req, [id]) => {
    needServer();
    return json({ deleted: true, ...(await deleteUserData(id)) });
  }, { action: 'people' }],
  // ---------- Data retention (admins) ----------
  ['GET', 'retention', async () => json(await getRetention()), { action: 'config' }],
  ['PUT', 'retention', async (req) => json(await setRetention(await body(req))), { action: 'config' }],
  ['POST', 'people/users/:id/memberships', async (req, [id]) => {
    needServer();
    const b = await body(req);
    const m = await addMembership(id, b);
    await audit('owner', 'people.membership.add', id, { membershipId: m.id, departmentId: m.departmentId, level: m.level });
    return json(m, 201);
  }, { action: 'people' }],
  ['PATCH', 'people/memberships/:id', async (req, [id]) => {
    needServer();
    const b = await body(req);
    const m = await updateMembership(id, b);
    await audit('owner', 'people.membership.update', id, { level: m.level });
    return json(m);
  }, { action: 'people' }],
  ['DELETE', 'people/memberships/:id', async (_req, [id]) => {
    needServer();
    await removeMembership(id);
    await audit('owner', 'people.membership.remove', id);
    return json({ ok: true });
  }, { action: 'people' }],

  // ---------- Personal API tokens (each user manages their own) ----------
  ['GET', 'tokens', async () => {
    needServer();
    const actor = currentActor();
    if (!actor || actor.kind !== 'user' || !actor.userId) return json({ tokens: [], breakglass: true });
    return json({ tokens: await listApiTokens(actor.userId) });
  }, { action: 'tokens' }],
  ['POST', 'tokens', async (req) => {
    needServer();
    const actor = currentActor();
    if (!actor || actor.kind !== 'user' || !actor.userId) throw Object.assign(new Error('Sign in as a person to create a personal API token.'), { status: 400 });
    const b = await body(req);
    const created = await createApiToken(actor.userId, { name: b.name, kind: b.kind, expiresAt: b.expiresAt });
    await audit('owner', 'token.create', created.record.id, { name: created.record.name, kind: created.record.kind, last4: created.record.last4 });
    return json(created, 201);
  }, { action: 'tokens' }],
  ['DELETE', 'tokens/:id', async (_req, [id]) => {
    needServer();
    const actor = currentActor();
    if (!actor) throw Object.assign(new Error('Unauthorized.'), { status: 401 });
    const row = await prisma().apiToken.findUnique({ where: { id }, select: { id: true, userId: true, revokedAt: true } });
    if (!row) throw Object.assign(new Error('Token not found.'), { status: 404 });
    if (actor.kind === 'user' && !actor.isAdmin && row.userId !== actor.userId) throw Object.assign(new Error('You can only revoke your own tokens.'), { status: 403 });
    await revokeApiToken(id);
    await audit('owner', 'token.revoke', id);
    return json({ ok: true });
  }, { action: 'tokens' }],
];
