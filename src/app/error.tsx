'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useT } from '@/components/dc/lang';

/** Shown when a page throws, instead of the framework error page. */
export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useT();
  useEffect(() => console.error(error), [error]);
  return (
    <div role="alert" className="mx-auto flex max-w-md flex-col items-center gap-3 rounded-xl border border-danger/40 bg-danger-soft px-6 py-10 text-center">
      <AlertTriangle className="size-6 text-danger" aria-hidden />
      <h1 className="text-lg font-semibold text-foreground">{t.errorTitle}</h1>
      <p className="text-sm text-fg-secondary">{t.errorBody}</p>
      <div className="flex flex-wrap justify-center gap-2">
        <button onClick={() => retry()} className="inline-flex min-h-11 items-center rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary-hover lg:min-h-9">{t.tryAgain}</button>
        <Link href="/" className="inline-flex min-h-11 items-center rounded-lg border border-control px-4 text-sm text-foreground hover:bg-surface-hover lg:min-h-9">{t.backHome}</Link>
      </div>
    </div>
  );
}
