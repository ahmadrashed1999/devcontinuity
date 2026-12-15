'use client';

import { useT } from '@/components/dc/lang';

/** Streaming placeholder for slow pages (Costs can take many seconds). */
export default function Loading() {
  const { t } = useT();
  return (
    <div role="status" aria-live="polite" className="space-y-4">
      <span className="sr-only">{t.loading}</span>
      <div className="h-8 w-56 animate-pulse rounded-lg bg-surface-hover" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => <div key={i} className="h-24 animate-pulse rounded-xl border border-border bg-card" />)}
      </div>
      <div className="h-64 animate-pulse rounded-xl border border-border bg-card" />
    </div>
  );
}
