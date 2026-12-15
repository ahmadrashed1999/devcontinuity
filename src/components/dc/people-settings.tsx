'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Loader2, UserPlus } from 'lucide-react';
import { api } from '@/lib/api';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useT } from './lang';
import { PeopleCsvImport } from './people-csv-import';
import type { Dict } from '@/lib/i18n';

interface Membership { id: string; departmentId: string | null; departmentName: string | null; departmentKey: string | null; level: string; createdAt: string }
interface Person { id: string; email: string; name: string; status: string; isAdmin: boolean; createdAt: string; lastSeenAt: string | null; memberships: Membership[] }
interface PeopleData { users: Person[]; departments: { id: string; key: string; name: string; nameAr: string }[]; levels: string[] }

const levelKey: Record<string, keyof Dict> = { viewer: 'levelViewer', member: 'levelMember', manager: 'levelManager', admin: 'levelAdmin' };

export function PeopleSettings() {
  const { t, lang } = useT();
  const [data, setData] = useState<PeopleData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [invite, setInvite] = useState({ email: '', name: '', isAdmin: false, departmentId: '', level: 'member' });
  const [adding, setAdding] = useState<Record<string, { departmentId: string; level: string }>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<PeopleData>('people'));
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void load();
  }, [load]);

  const run = async (fn: () => Promise<unknown>, okMsg: string) => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await fn();
      setMsg(okMsg);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submitInvite = async (e: FormEvent) => {
    e.preventDefault();
    await run(
      () =>
        api('people/invite', {
          method: 'POST',
          json: {
            email: invite.email,
            name: invite.name || undefined,
            isAdmin: invite.isAdmin,
            memberships: [{ departmentId: invite.departmentId || null, level: invite.level }],
          },
        }),
      t.peopleInvited,
    );
    setInvite({ email: '', name: '', isAdmin: false, departmentId: '', level: 'member' });
  };

  if (!data) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 text-sm text-muted-foreground">
          {err ? <span role="alert">{err}</span> : <><Loader2 className="size-4 animate-spin" /> …</>}
        </CardContent>
      </Card>
    );
  }

  const deptName = (d: { name: string; nameAr: string }) => (lang === 'ar' ? d.nameAr || d.name : d.name);

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t.peopleSubtitle}</p>
      {err && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">{err}</div>}
      {msg && <div role="status" className="rounded-lg border border-border bg-secondary/40 p-3 text-sm">{msg}</div>}

      <Card>
        <CardHeader>
          <CardTitle>{t.peopleInviteTitle}</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={(e) => void submitInvite(e)} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1">
              <Label htmlFor="invite-email">{t.peopleEmail}</Label>
              <Input id="invite-email" type="email" required value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} dir="ltr" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="invite-name">{t.peopleNameOptional}</Label>
              <Input id="invite-name" value={invite.name} onChange={(e) => setInvite({ ...invite, name: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="invite-dept">{t.peopleDepartment}</Label>
              <select id="invite-dept" value={invite.departmentId} onChange={(e) => setInvite({ ...invite, departmentId: e.target.value })} className="h-8 w-full rounded-lg border border-input bg-background px-2 text-sm">
                <option value="">{t.peopleCompanyWide}</option>
                {data.departments.map((d) => (
                  <option key={d.id} value={d.id}>{deptName(d)}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="invite-level">{t.peopleLevel}</Label>
              <select id="invite-level" value={invite.level} onChange={(e) => setInvite({ ...invite, level: e.target.value })} className="h-8 w-full rounded-lg border border-input bg-background px-2 text-sm">
                {data.levels.map((l) => (
                  <option key={l} value={l}>{t[levelKey[l] ?? 'levelViewer']}</option>
                ))}
              </select>
            </div>
            <label className="flex items-center gap-2 text-sm sm:col-span-2 lg:col-span-3">
              <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={invite.isAdmin} onChange={(e) => setInvite({ ...invite, isAdmin: e.target.checked })} />
              <span>{t.peopleAdmin}</span>
              <span className="text-xs text-muted-foreground">{t.peopleAdminHint}</span>
            </label>
            <div className="flex items-end">
              <Button type="submit" disabled={busy} className="w-full">
                <UserPlus className="size-4" />
                {t.peopleInvite}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <PeopleCsvImport onImported={load} />

      {data.users.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t.peopleNoUsers}</p>
      ) : (
        <div className="space-y-3">
          {data.users.map((u) => {
            const addState = adding[u.id] ?? { departmentId: '', level: 'member' };
            return (
              <Card key={u.id}>
                <CardHeader className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <CardTitle className="break-words">{u.name}</CardTitle>
                    <div className="font-mono text-xs text-muted-foreground" dir="ltr">{u.email}</div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {u.isAdmin && <span className="rounded-md border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-xs font-medium">{t.peopleAdmin}</span>}
                    <span className={u.status === 'active' ? 'rounded-md border border-border bg-secondary px-1.5 py-0.5 text-xs' : 'rounded-md border border-destructive/40 bg-destructive/10 px-1.5 py-0.5 text-xs'}>
                      {u.status === 'active' ? t.peopleActive : t.peopleDisabled}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        if (u.status === 'active' && !window.confirm(t.peopleConfirmDisable)) return;
                        void run(() => api(`people/users/${u.id}`, { method: 'PATCH', json: { status: u.status === 'active' ? 'disabled' : 'active' } }), t.peopleSaved);
                      }}
                    >
                      {u.status === 'active' ? t.peopleDisable : t.peopleEnable}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void run(() => api(`people/users/${u.id}`, { method: 'PATCH', json: { isAdmin: !u.isAdmin } }), t.peopleSaved)}
                    >
                      {u.isAdmin ? t.peopleRemove : t.peopleAdmin}
                    </Button>
                    <a href={`/api/people/users/${encodeURIComponent(u.id)}/export`} download className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                      {t.peopleExportData}
                    </a>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={busy}
                      onClick={() => {
                        const typed = window.prompt(t.peopleConfirmDeleteData.replace('{name}', u.name));
                        if (typed === null) return;
                        if (typed.trim().toLowerCase() !== u.email.toLowerCase()) return setErr(t.peopleDeleteMismatch);
                        void run(() => api(`people/users/${u.id}`, { method: 'DELETE' }), t.peopleDeleted);
                      }}
                    >
                      {t.peopleDeleteData}
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="space-y-2">
                  <div className="text-xs font-medium text-muted-foreground">{t.peopleMemberships}</div>
                  {u.memberships.map((m) => (
                    <div key={m.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-2">
                      <span className="min-w-0 flex-1 text-sm">{m.departmentId === null ? t.peopleCompanyWide : m.departmentName ?? m.departmentKey ?? m.departmentId}</span>
                      <select
                        aria-label={t.peopleLevel}
                        value={m.level}
                        className="h-8 rounded-lg border border-input bg-background px-2 text-sm"
                        disabled={busy}
                        onChange={(e) => void run(() => api(`people/memberships/${m.id}`, { method: 'PATCH', json: { level: e.target.value } }), t.peopleSaved)}
                      >
                        {data.levels.map((l) => (
                          <option key={l} value={l}>{t[levelKey[l] ?? 'levelViewer']}</option>
                        ))}
                      </select>
                      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api(`people/memberships/${m.id}`, { method: 'DELETE' }), t.peopleSaved)}>
                        {t.peopleRemove}
                      </Button>
                    </div>
                  ))}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <select
                      aria-label={t.peopleDepartment}
                      value={addState.departmentId}
                      className="h-8 rounded-lg border border-input bg-background px-2 text-sm"
                      onChange={(e) => setAdding({ ...adding, [u.id]: { ...addState, departmentId: e.target.value } })}
                    >
                      <option value="">{t.peopleCompanyWide}</option>
                      {data.departments.map((d) => (
                        <option key={d.id} value={d.id}>{deptName(d)}</option>
                      ))}
                    </select>
                    <select
                      aria-label={t.peopleLevel}
                      value={addState.level}
                      className="h-8 rounded-lg border border-input bg-background px-2 text-sm"
                      onChange={(e) => setAdding({ ...adding, [u.id]: { ...addState, level: e.target.value } })}
                    >
                      {data.levels.map((l) => (
                        <option key={l} value={l}>{t[levelKey[l] ?? 'levelViewer']}</option>
                      ))}
                    </select>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void run(() => api(`people/users/${u.id}/memberships`, { method: 'POST', json: { departmentId: addState.departmentId || null, level: addState.level } }), t.peopleSaved).then(() =>
                          setAdding({ ...adding, [u.id]: { departmentId: '', level: 'member' } }),
                        )
                      }
                    >
                      {t.peopleAddAccess}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
