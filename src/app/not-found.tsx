import Link from 'next/link';
import { SearchX } from 'lucide-react';
import { getT } from '@/lib/server-i18n';

export default async function NotFound() {
  const { t } = await getT();
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 rounded-xl border border-border bg-card px-6 py-10 text-center">
      <SearchX className="size-6 text-muted-foreground" aria-hidden />
      <h1 className="text-lg font-semibold text-foreground">{t.notFoundTitle}</h1>
      <p className="text-sm text-fg-secondary">{t.notFoundBody}</p>
      <Link href="/" className="inline-flex min-h-11 items-center rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary-hover lg:min-h-9">{t.backHome}</Link>
    </div>
  );
}
