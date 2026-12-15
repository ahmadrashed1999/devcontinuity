'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useT } from './lang';

const FIELDS = [
  ['eventsDays', 'retentionEvents', 'retentionEventsHint'],
  ['runsDays', 'retentionRuns', 'retentionRunsHint'],
  ['auditDays', 'retentionAudit', 'retentionAuditHint'],
  ['notificationsDays', 'retentionNotifications', 'retentionNotificationsHint'],
] as const;
type Key = (typeof FIELDS)[number][0];
type Retention = Record<Key, number | null>;

/** Admin setting: how long each kind of data is kept (empty = forever). */
export function RetentionSettings() {
  const { t } = useT();
  const [form, setForm] = useState<Record<Key, string> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const apply = (r: Retention) => setForm(Object.fromEntries(FIELDS.map(([k]) => [k, r[k] === null ? '' : String(r[k])])) as Record<Key, string>);
  useEffect(() => {
    api<Retention>('retention').then(apply, (e: Error) => setErr(e.message));
  }, []);

  const save = async () => {
    if (!form) return;
    setErr(null);
    setMsg(null);
    const body: Partial<Retention> = {};
    for (const [k] of FIELDS) {
      const v = form[k].trim();
      if (v && !/^\d+$/.test(v)) return setErr(t.retentionInvalid);
      const n = v ? Number(v) : null;
      if (n !== null && (n < 1 || n > 3650)) return setErr(t.retentionInvalid);
      body[k] = n;
    }
    setBusy(true);
    try {
      apply(await api<Retention>('retention', { method: 'PUT', json: body }));
      setMsg(t.retentionSaved);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t.retentionTitle}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">{t.retentionHint}</p>
        {err && <div role="alert" className="rounded-lg border border-danger/40 bg-danger-soft p-3 text-sm">{err}</div>}
        {msg && <div role="status" className="rounded-lg border border-success/40 bg-success-soft p-3 text-sm">{msg}</div>}
        {!form ? (
          <p className="text-sm text-muted-foreground">…</p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {FIELDS.map(([k, label, hint]) => (
              <div key={k} className="space-y-1.5 rounded-lg border border-border p-3">
                <Label htmlFor={`retention-${k}`}>{t[label]}</Label>
                <div className="flex items-center gap-2">
                  <Input id={`retention-${k}`} inputMode="numeric" dir="ltr" className="w-32" value={form[k]} placeholder={t.retentionForever} onChange={(e) => setForm({ ...form, [k]: e.target.value })} aria-describedby={`retention-${k}-hint`} />
                  <span className="text-sm text-muted-foreground">{t.retentionDays}</span>
                </div>
                <p id={`retention-${k}-hint`} className="text-xs text-subtle">{t[hint]}</p>
              </div>
            ))}
          </div>
        )}
        <p className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-xs">{t.retentionWarning}</p>
        <Button type="button" disabled={busy || !form} onClick={() => void save()}>
          {t.retentionSave}
        </Button>
      </CardContent>
    </Card>
  );
}
