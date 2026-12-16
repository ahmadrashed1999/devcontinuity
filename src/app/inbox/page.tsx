import { PageHeader } from '@/components/dc/ui';
import { InboxClient, type InboxClientData } from '@/components/dc/inbox-client';
import { getT, pageTitle } from '@/lib/server-i18n';
import { getPageAuth } from '@/server/auth/page-auth';
import { ensureDb } from '@/server/db';
import { emptyInbox, getInbox } from '@/server/inbox';
import { serverMode } from '@/server/config';

export const generateMetadata = pageTitle('inbox');

export const dynamic = 'force-dynamic';

export default async function InboxPage() {
  await ensureDb();
  const { t } = await getT();
  const auth = await getPageAuth();
  const inbox = serverMode() && auth.actor?.kind === 'user' ? await getInbox(auth.actor, { limit: 20 }) : emptyInbox();
  return (
    <div className="space-y-4">
      <PageHeader title={t.inbox} subtitle={t.inboxSubtitle} />
      <InboxClient initial={inbox as unknown as InboxClientData} />
    </div>
  );
}
