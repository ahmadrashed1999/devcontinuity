'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Building2, Check, Loader2 } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useT } from './lang';

interface TemplateInfo {
  id: string;
  name: string;
  nameAr: string;
  description: string;
  descriptionAr: string;
  departments: { key: string; name: string; nameAr: string; description: string; roleCount: number; exists: boolean; roles: { key: string; title: string; titleAr: string; level: string; exists: boolean }[] }[];
  roleCount: number;
  departmentCount: number;
}

const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k] ?? ''));

export function TemplatesPanel({ aiOrg, onApplied }: { aiOrg: boolean; onApplied?: () => void }) {
  const { t, lang } = useT();
  const [templates, setTemplates] = useState<TemplateInfo[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ templates: TemplateInfo[] }>('org/templates');
      setTemplates(r.templates);
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    if (aiOrg) void load();
  }, [aiOrg, load]);

  if (!aiOrg) {
    return (
      <Card>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>{t.setupFeatureOff}</p>
          <Link href="/settings?tab=features" className="text-primary hover:underline">{t.setupOpenFeatures}</Link>
        </CardContent>
      </Card>
    );
  }
  if (!templates) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 text-sm text-muted-foreground">
          {err ? <span role="alert">{err}</span> : <><Loader2 className="size-4 animate-spin" /> …</>}
        </CardContent>
      </Card>
    );
  }

  const apply = async (id: string) => {
    setBusy(id);
    setErr(null);
    setMsg(null);
    try {
      const r = await api<{ departmentsCreated: number; rolesCreated: number; skipped: number }>('org/templates/apply', { method: 'POST', json: { templateId: id } });
      setMsg(fill(t.templatesApplied, { departments: r.departmentsCreated, roles: r.rolesCreated, skipped: r.skipped }));
      await load();
      onApplied?.();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t.templatesSubtitle}</p>
      {err && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">{err}</div>}
      {msg && <div role="status" className="rounded-lg border border-border bg-secondary/40 p-3 text-sm">{msg}</div>}
      <div className="grid gap-4 lg:grid-cols-3">
        {templates.map((tpl) => (
          <Card key={tpl.id} className="flex flex-col">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Building2 className="size-4 text-primary" />
                {lang === 'ar' && tpl.nameAr ? tpl.nameAr : tpl.name}
              </CardTitle>
              <div className="flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
                <span className="rounded border border-border px-1.5 py-0.5">{fill(t.templatesDepartments, { n: tpl.departmentCount })}</span>
                <span className="rounded border border-border px-1.5 py-0.5">{fill(t.templatesRoles, { n: tpl.roleCount })}</span>
              </div>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col gap-3">
              <p className="text-sm text-muted-foreground">{lang === 'ar' && tpl.descriptionAr ? tpl.descriptionAr : tpl.description}</p>
              <ul className="flex-1 space-y-1.5 text-xs">
                {tpl.departments.map((d) => (
                  <li key={d.key} className="rounded-lg border border-border bg-background/40 p-2">
                    <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                      <span>{lang === 'ar' && d.nameAr ? d.nameAr : d.name}</span>
                      {d.exists ? <span className="rounded border border-success/40 px-1 text-[10px] text-success">{t.templatesExisting}</span> : <span className="rounded border border-border px-1 text-[10px] text-muted-foreground">{t.templatesNew}</span>}
                    </div>
                    <div className="mt-1 text-muted-foreground">
                      {d.roles.map((r) => (lang === 'ar' && r.titleAr ? r.titleAr : r.title)).join(' · ')}
                    </div>
                  </li>
                ))}
              </ul>
              <Button type="button" disabled={!!busy} onClick={() => void apply(tpl.id)} className="w-full">
                {busy === tpl.id ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
                {busy === tpl.id ? t.templatesApplying : t.templatesApply}
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
