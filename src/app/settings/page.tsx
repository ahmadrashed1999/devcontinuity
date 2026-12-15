import { SettingsForm } from '@/components/dc/panels';
import { AdvancedSettings, AgentPathsSettings, ProvidersSettings, RemoteSettings } from '@/components/dc/settings-ui';
import { KV, PageHeader, Panel, Tabs } from '@/components/dc/ui';
import { APP_VERSION, dataDir } from '@/server/config';
import { ensureDb, prisma } from '@/server/db';
import { getT } from '@/lib/server-i18n';
import { FeaturesSettings } from '@/components/dc/live-ui';
import { FallbackAgentSetting } from '@/components/dc/limit-handoff';
import { aiOrgEnabled } from '@/server/features';
import { getPageAuth } from '@/server/auth/page-auth';
import { PeopleSettings } from '@/components/dc/people-settings';
import { ApiTokensSettings } from '@/components/dc/tokens-settings';
import { ConnectorSettings } from '@/components/dc/connector-settings';
import { NotifySettings } from '@/components/dc/notify-settings';

export const dynamic = 'force-dynamic';

export default async function SettingsPage({ searchParams }: PageProps<'/settings'>) {
  await ensureDb();
  const { t } = await getT();
  const sp = await searchParams;
  const requested = typeof sp.tab === 'string' ? sp.tab : 'ai';
  const aiOrg = await aiOrgEnabled();
  const projects = await prisma().project.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } });
  const pageAuth = await getPageAuth();
  const isServer = pageAuth.mode === 'server';
  const perms = pageAuth.permissions;
  const adminTabs = [
    { id: 'ai', label: t.stAi },
    { id: 'general', label: t.stGeneral },
    { id: 'agents', label: t.stAgents },
    { id: 'features', label: t.stFeatures },
    ...(aiOrg ? [{ id: 'org', label: t.stOrg }] : []),
    { id: 'remote', label: t.stRemote },
  ];
  // In server mode hide tabs whose API actions the signed-in person may not perform.
  const tabs = isServer
    ? [...(perms.admin ? adminTabs : []), { id: 'tokens', label: t.tokens }, { id: 'connector', label: t.connector }, { id: 'notify', label: t.notifications }, ...(perms.people ? [{ id: 'people', label: t.people }] : []), { id: 'security', label: t.stSecurity }]
    : [...adminTabs, { id: 'security', label: t.stSecurity }];
  const tab = tabs.some((x) => x.id === requested) ? requested : tabs[0]?.id ?? 'security';
  return (
    <div className="space-y-6">
      <PageHeader title={t.settings} />
      <Tabs base="/settings" active={tab} tabs={tabs} />
      {tab === 'ai' && <ProvidersSettings projects={projects} />}
      {tab === 'general' && <SettingsForm />}
      {tab === 'agents' && (
        <div className="space-y-6">
          <FallbackAgentSetting />
          <AgentPathsSettings />
        </div>
      )}
      {tab === 'features' && <FeaturesSettings />}
      {tab === 'org' && <AdvancedSettings />}
      {tab === 'remote' && <RemoteSettings />}
      {tab === 'tokens' && <ApiTokensSettings />}
      {tab === 'connector' && <ConnectorSettings />}
      {tab === 'notify' && <NotifySettings />}
      {tab === 'people' && <PeopleSettings />}
      {tab === 'security' && (
        <Panel title={t.stSecurityTitle}>
          <KV items={[
            [t.stVersion, APP_VERSION],
            [t.stDataFolder, <span key="d" className="font-mono text-xs" dir="ltr">{dataDir()}</span>],
            [t.stNetwork, t.stNetworkV],
            [t.stApi, t.stApiV],
            [t.stOriginals, t.stOriginalsV],
            [t.stSecrets, t.stSecretsV],
            ...(aiOrg ? [[t.stOrgName, t.stOrgV] as [string, string]] : []),
            [t.stCommands, t.stCommandsV],
            [t.stGit, t.stGitV],
            [t.stAudit, t.stAuditV],
            [t.stTelemetry, t.stTelemetryV],
          ]} />
        </Panel>
      )}
    </div>
  );
}
