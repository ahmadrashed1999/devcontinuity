'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Briefcase, Loader2, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { useT } from './lang';

interface CatalogRole {
  id: string;
  title: string;
  titleAr: string;
  description: string;
  descriptionAr: string;
  level: 'worker' | 'head';
  modelRoute: string;
  autonomy: string;
  instructions: string;
}
interface Dept { id: string; key: string; name: string; nameAr: string; enabled: boolean }

const fill = (s: string, v: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? '');

export function RoleCatalog({ aiOrg }: { aiOrg?: boolean }) {
  const { t, lang } = useT();
  const [catalog, setCatalog] = useState<CatalogRole[] | null>(null);
  const [departments, setDepartments] = useState<Dept[]>([]);
  const [departmentId, setDepartmentId] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ catalog: CatalogRole[]; departments: Dept[] }>('org/catalog');
      setCatalog(r.catalog);
      const active = r.departments.filter((d) => d.enabled);
      setDepartments(active);
      setDepartmentId((cur) => (cur && active.some((d) => d.id === cur) ? cur : active[0]?.id ?? ''));
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    if (aiOrg !== false) void load();
  }, [aiOrg, load]);

  if (aiOrg === false) {
    return (
      <Card>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>{t.setupFeatureOff}</p>
          <Link href="/settings?tab=features" className="text-primary hover:underline">{t.setupOpenFeatures}</Link>
        </CardContent>
      </Card>
    );
  }
  if (!catalog) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 text-sm text-muted-foreground">
          {err ? <span role="alert">{err}</span> : <><Loader2 className="size-4 animate-spin" /> …</>}
        </CardContent>
      </Card>
    );
  }

  const deptName = (d: Dept) => (lang === 'ar' && d.nameAr ? d.nameAr : d.name);

  const add = async (item: CatalogRole) => {
    if (!departmentId) {
      setErr(t.catalogNoDepartments);
      return;
    }
    setBusy(item.id);
    setErr(null);
    setMsg(null);
    try {
      await api('org/catalog/apply', { method: 'POST', json: { catalogId: item.id, departmentId } });
      const d = departments.find((x) => x.id === departmentId);
      setMsg(fill(t.catalogAdded, { title: lang === 'ar' && item.titleAr ? item.titleAr : item.title, department: d ? deptName(d) : '' }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t.catalogSubtitle}</p>
      {err && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">{err}</div>}
      {msg && <div role="status" className="rounded-lg border border-border bg-secondary/40 p-3 text-sm">{msg}</div>}
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor="catalog-department">{t.catalogDepartment}</Label>
          <select id="catalog-department" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} className="h-8 min-w-56 rounded-lg border border-input bg-background px-2 text-sm">
            {departments.length === 0 && <option value="">—</option>}
            {departments.map((d) => <option key={d.id} value={d.id}>{deptName(d)}</option>)}
          </select>
        </div>
        {departments.length === 0 && <span className="text-xs text-warning">{t.catalogNoDepartments}</span>}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {catalog.map((item) => (
          <Card key={item.id} className="flex flex-col">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Briefcase className="size-4 text-primary" />
                {lang === 'ar' && item.titleAr ? item.titleAr : item.title}
              </CardTitle>
              <div className="flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
                <span className="rounded border border-border px-1.5 py-0.5">{item.level === 'head' ? t.catalogHead : t.catalogWorker}</span>
                <span className="rounded border border-border px-1.5 py-0.5">{t.catalogAutonomy}: {item.autonomy}</span>
                <span className="rounded border border-border px-1.5 py-0.5 font-mono" dir="ltr">{item.modelRoute}</span>
              </div>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col gap-3">
              <p className="flex-1 text-sm text-muted-foreground">{lang === 'ar' && item.descriptionAr ? item.descriptionAr : item.description}</p>
              <Button type="button" size="sm" disabled={!!busy || !departmentId} onClick={() => void add(item)}>
                {busy === item.id ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
                {t.catalogAdd}
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
