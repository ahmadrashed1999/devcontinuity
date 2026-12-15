import Link from 'next/link';
import { DecisionCard, type Decision } from '@/modules/org/ui';
import { Empty, PageHeader } from '@/components/dc/ui';
import { ensureDb, prisma } from '@/server/db';
import { getT, pageTitle } from '@/lib/server-i18n';
import { cn } from '@/lib/utils';

export const generateMetadata = pageTitle('navInbox');

export const dynamic = 'force-dynamic';

/** Finished work waiting for approval (merge, deliverable, comparison); shown with its work attached. */
const REVIEW_KINDS = ['merge', 'artifact', 'compare'];

/** Inbox: every decision waiting for the owner, finished work to review included (was Decision Inbox + Review Queue). */
export default async function InboxPage({ searchParams }: PageProps<'/owner/decisions'>) {
  await ensureDb();
  const { t } = await getT();
  const sp = await searchParams;
  const view = sp.view === 'review' || sp.status === 'answered' || sp.view === 'answered' ? (sp.view === 'review' ? 'review' : 'answered') : 'all';
  const rows = await prisma().decisionRequest.findMany({
    where: view === 'answered' ? { status: 'answered' } : { status: 'pending', ...(view === 'review' ? { kind: { in: REVIEW_KINDS } } : {}) },
    orderBy: { createdAt: view === 'answered' ? 'desc' : 'asc' },
    take: 100,
  });
  const chip = (v: string, label: string) => (
    <Link href={v === 'all' ? '/owner/decisions' : `/owner/decisions?view=${v}`} aria-current={view === v ? 'page' : undefined} className={cn('inline-flex min-h-11 items-center rounded-full border px-3.5 text-sm lg:min-h-9', view === v ? 'border-primary bg-primary-soft text-foreground' : 'border-border text-muted-foreground hover:bg-surface-hover')}>
      {label}
    </Link>
  );
  return (
    <div className="space-y-4">
      <PageHeader title={t.navInbox} subtitle={t.decInboxSubtitle} />
      <nav aria-label={t.navInbox} className="flex flex-wrap gap-2">
        {chip('all', t.inboxWaiting)}
        {chip('review', t.decInboxReviews)}
        {chip('answered', t.inboxHistory)}
      </nav>
      {rows.length === 0 && <Empty>{view === 'answered' ? t.inboxEmptyHistory : view === 'review' ? t.inboxEmptyReviews : t.decInboxEmpty}</Empty>}
      {rows.map((d) => <DecisionCard key={d.id} d={{ ...d, createdAt: d.createdAt.toISOString() } as unknown as Decision} showWork={REVIEW_KINDS.includes(d.kind)} />)}
    </div>
  );
}
