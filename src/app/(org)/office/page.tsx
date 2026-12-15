import { PageHeader } from '@/components/dc/ui';
import type { Decision } from '@/modules/org/ui';
import { OfficeClient, type OfficeDepartment, type OfficeRole } from '@/modules/org/office-ui';
import { officeSnapshot, officeTwoDThreshold } from '@/modules/org/office-api';
import { ensureDb, prisma } from '@/server/db';
import { getT, pageTitle } from '@/lib/server-i18n';

export const generateMetadata = pageTitle('office');

export const dynamic = 'force-dynamic';

/**
 * Virtual Office. Server-loads the floor, the pending approvals and the decisions, then hands them
 * to the client floor. Everything that calls a model goes through the office API.
 */
export default async function OfficePage() {
  await ensureDb();
  const { t, lang } = await getT();
  const snapshot = await officeSnapshot();
  const twoDThreshold = await officeTwoDThreshold();
  const decisions = await prisma().decisionRequest.findMany({ where: { status: 'pending' }, orderBy: { createdAt: 'desc' }, take: 50 });
  const initial = {
    seeded: snapshot.seeded,
    roles: snapshot.roles as OfficeRole[],
    departments: snapshot.departments as unknown as OfficeDepartment[],
    formerRoles: snapshot.formerRoles as OfficeRole[],
    pending: snapshot.pending,
    decisions: decisions.map((d) => ({ ...d, createdAt: d.createdAt.toISOString() })) as unknown as Decision[],
    killSwitch: snapshot.killSwitch,
  };
  return (
    <div className="space-y-4">
      <PageHeader title={t.office} subtitle={t.officeSubtitle} />
      <OfficeClient t={t} lang={lang} initial={initial} twoDThreshold={twoDThreshold} />
    </div>
  );
}
