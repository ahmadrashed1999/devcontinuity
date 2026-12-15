'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Loader2, Save, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useT } from './lang';

interface PolicyData {
  policies: { allowedExecutors: string[] | null; autonomyLimit: string; departmentKillSwitches: Record<string, boolean> };
  executors: { id: string; label: string }[];
  departments: { id: string; key: string; name: string; nameAr: string; budgetUsd: number | null; enabled: boolean; killSwitch: boolean }[];
}

const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k] ?? ''));

export function CompanyPolicies({ aiOrg }: { aiOrg: boolean }) {
  const { t, lang } = useT();
  const [data, setData] = useState<PolicyData | null>(null);
  const [allowAll, setAllowAll] = useState(true);
  const [allowed, setAllowed] = useState<string[]>([]);
  const [autonomyLimit, setAutonomyLimit] = useState('L3');
  const [budgets, setBudgets] = useState<Record<string, string>>({});
  const [switches, setSwitches] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const applyData = (d: PolicyData) => {
    setData(d);
    setAllowAll(d.policies.allowedExecutors === null);
    setAllowed(d.policies.allowedExecutors ?? d.executors.map((e) => e.id));
    setAutonomyLimit(d.policies.autonomyLimit);
    setBudgets(Object.fromEntries(d.departments.map((dep) => [dep.key, dep.budgetUsd === null ? '' : String(dep.budgetUsd)])));
    setSwitches(Object.fromEntries(d.departments.map((dep) => [dep.key, dep.killSwitch])));
  };

  const load = useCallback(async () => {
    try {
      applyData(await api<PolicyData>('org/policy'));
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
  if (!data) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 text-sm text-muted-foreground">
          {err ? <span role="alert">{err}</span> : <><Loader2 className="size-4 animate-spin" /> …</>}
        </CardContent>
      </Card>
    );
  }

  const deptName = (d: PolicyData['departments'][number]) => (lang === 'ar' && d.nameAr ? d.nameAr : d.name);

  const save = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      if (!allowAll && allowed.length === 0) throw new Error(t.policiesAllowedHint);
      const departmentBudgets: Record<string, number | null> = {};
      for (const d of data.departments) {
        const raw = (budgets[d.key] ?? '').trim();
        if (!raw) departmentBudgets[d.key] = null;
        else {
          const n = Number(raw);
          if (!Number.isFinite(n) || n < 0) throw new Error(t.policiesBudgetInvalid);
          departmentBudgets[d.key] = n;
        }
      }
      const r = await api<{ changedRoles: number; killedDepartments: number }>('org/policy', {
        method: 'PUT',
        json: { allowedExecutors: allowAll ? null : allowed, autonomyLimit, departmentKillSwitches: switches, departmentBudgets },
      });
      setMsg(r.changedRoles || r.killedDepartments ? fill(t.policiesSaved, { roles: r.changedRoles, departments: r.killedDepartments }) : t.policiesSavedSimple);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const autonomyLabels: Record<string, string> = {
    L0: t.policiesAutonomyL0,
    L1: t.policiesAutonomyL1,
    L2: t.policiesAutonomyL2,
    L3: t.policiesAutonomyL3,
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t.policiesSubtitle}</p>
      {err && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">{err}</div>}
      {msg && <div role="status" className="rounded-lg border border-border bg-secondary/40 p-3 text-sm">{msg}</div>}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><ShieldCheck className="size-4 text-primary" /> {t.policiesAllowedAgents}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">{t.policiesAllowedHint}</p>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={allowAll}
              onChange={(e) => {
                setAllowAll(e.target.checked);
                if (!e.target.checked && allowed.length === 0) setAllowed(data.executors.map((x) => x.id));
              }}
            />
            {t.policiesAllowAll}
          </label>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {data.executors.map((ex) => (
              <label key={ex.id} className="flex items-center gap-2 rounded-lg border border-border bg-background/40 px-2 py-1.5 text-sm">
                <input
                  type="checkbox"
                  disabled={allowAll}
                  checked={allowAll || allowed.includes(ex.id)}
                  onChange={(e) => setAllowed((cur) => (e.target.checked ? [...new Set([...cur, ex.id])] : cur.filter((x) => x !== ex.id)))}
                />
                <span className="min-w-0 truncate">{ex.id === 'api' ? t.policiesAgentApi : ex.label}</span>
                <span className="ms-auto font-mono text-[10px] text-muted-foreground" dir="ltr">{ex.id}</span>
              </label>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t.policiesAutonomy}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <p className="text-sm text-muted-foreground">{t.policiesAutonomyHint}</p>
          <select value={autonomyLimit} onChange={(e) => setAutonomyLimit(e.target.value)} aria-label={t.policiesAutonomy} className="h-8 rounded-lg border border-input bg-background px-2 text-sm">
            {['L0', 'L1', 'L2', 'L3'].map((l) => <option key={l} value={l}>{autonomyLabels[l]}</option>)}
          </select>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t.policiesDepartments}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">{t.policiesKillSwitchHint}</p>
          {data.departments.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t.policiesNoDepartments}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead>
                  <tr className="border-b border-border text-start text-xs text-muted-foreground">
                    <th className="py-2 pe-3 text-start font-medium">{t.catalogDepartment}</th>
                    <th className="py-2 pe-3 text-start font-medium">{t.policiesBudget}</th>
                    <th className="py-2 text-start font-medium">{t.policiesKillSwitch}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.departments.map((d) => (
                    <tr key={d.key} className="border-b border-border/60 last:border-0">
                      <td className="py-2 pe-3">
                        <div className="font-medium text-foreground">{deptName(d)}</div>
                        <div className="font-mono text-[10px] text-muted-foreground" dir="ltr">{d.key}</div>
                      </td>
                      <td className="py-2 pe-3">
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={budgets[d.key] ?? ''}
                          onChange={(e) => setBudgets({ ...budgets, [d.key]: e.target.value })}
                          aria-label={`${t.policiesBudget}: ${deptName(d)}`}
                          placeholder={t.policiesNoBudget}
                          dir="ltr"
                          className="h-8 w-36 rounded-lg border border-input bg-background px-2 text-sm"
                        />
                      </td>
                      <td className="py-2">
                        <label className="inline-flex items-center gap-2">
                          <input type="checkbox" checked={!!switches[d.key]} onChange={(e) => setSwitches({ ...switches, [d.key]: e.target.checked })} />
                          <span className={switches[d.key] ? 'text-danger' : 'text-muted-foreground'}>{switches[d.key] ? t.officeKillSwitchOn : t.officeKillSwitchOff}</span>
                        </label>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Button type="button" disabled={busy} onClick={() => void save()}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
            {t.policiesSave}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
