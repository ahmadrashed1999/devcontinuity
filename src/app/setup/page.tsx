import { PageHeader, Tabs } from '@/components/dc/ui';
import { SetupWizard } from '@/components/dc/setup-wizard';
import { TemplatesPanel } from '@/components/dc/templates-panel';
import { RoleCatalog } from '@/components/dc/role-catalog';
import { ConfigFileSettings } from '@/components/dc/config-file-settings';
import { CompanyPolicies } from '@/components/dc/company-policies';
import { getT, pageTitle } from '@/lib/server-i18n';
import { getPageAuth } from '@/server/auth/page-auth';
import { ensureDb, prisma } from '@/server/db';
import { aiOrgEnabled } from '@/server/features';

export const generateMetadata = pageTitle('setup');

export const dynamic = 'force-dynamic';

export default async function SetupPage({ searchParams }: PageProps<'/setup'>) {
  await ensureDb();
  const { t } = await getT();
  const auth = await getPageAuth();
  if (auth.mode === 'server' && !auth.permissions.admin) {
    return (
      <div className="space-y-4">
        <PageHeader title={t.setup} subtitle={t.setupSubtitle} />
        <div className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">{t.setupAdminOnly}</div>
      </div>
    );
  }
  const sp = await searchParams;
  const requested = typeof sp.tab === 'string' ? sp.tab : 'wizard';
  const tabs = [
    { id: 'wizard', label: t.setupWizard },
    { id: 'templates', label: t.setupTemplatesTab },
    { id: 'catalog', label: t.setupCatalogTab },
    { id: 'config', label: t.setupConfigTab },
    { id: 'policies', label: t.setupPoliciesTab },
  ];
  const tab = tabs.some((x) => x.id === requested) ? requested : 'wizard';
  const [aiOrg, projects] = await Promise.all([
    aiOrgEnabled(),
    prisma().project.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } }),
  ]);
  return (
    <div className="space-y-6">
      <PageHeader title={t.setup} subtitle={t.setupSubtitle} />
      <Tabs base="/setup" active={tab} tabs={tabs} />
      {tab === 'wizard' && <SetupWizard projects={projects} aiOrg={aiOrg} />}
      {tab === 'templates' && <TemplatesPanel aiOrg={aiOrg} />}
      {tab === 'catalog' && <RoleCatalog aiOrg={aiOrg} />}
      {tab === 'config' && <ConfigFileSettings aiOrg={aiOrg} />}
      {tab === 'policies' && <CompanyPolicies aiOrg={aiOrg} />}
    </div>
  );
}
