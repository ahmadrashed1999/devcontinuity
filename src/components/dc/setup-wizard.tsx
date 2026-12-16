'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check, Loader2 } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ProvidersSettings } from './settings-ui';
import { TemplatesPanel } from './templates-panel';
import { PeopleCsvImport } from './people-csv-import';
import { useT } from './lang';

interface SetupState {
  mode: 'personal' | 'server';
  companyName: string;
  signInMethod: string;
  setupCompletedAt: string | null;
  signIn: { alb: boolean; oidc: boolean; magicLink: boolean };
  publicUrl: string;
  org: { aiOrg: boolean; departments: number; roles: number; people: number };
}

const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k] ?? ''));

export function SetupWizard({ projects, aiOrg: initialAiOrg }: { projects: { id: string; name: string }[]; aiOrg: boolean }) {
  const { t } = useT();
  const router = useRouter();
  const [state, setState] = useState<SetupState | null>(null);
  const [step, setStep] = useState(0);
  const [companyName, setCompanyName] = useState('');
  const [signInMethod, setSignInMethod] = useState('');
  const [aiOrg, setAiOrg] = useState(initialAiOrg);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [finished, setFinished] = useState(false);

  const apply = (s: SetupState) => {
    setState(s);
    setCompanyName(s.companyName);
    setSignInMethod(s.signInMethod);
    setAiOrg(s.org.aiOrg);
  };

  useEffect(() => {
    api<SetupState>('setup').then(apply).catch((e) => setErr((e as Error).message));
  }, []);

  const save = useCallback(async (patch: Record<string, unknown>) => {
    const s = await api<SetupState>('setup', { method: 'PUT', json: patch });
    apply(s);
    router.refresh(); // the sidebar shows the company name and, once on, the Organization section
    return s;
  }, [router]);

  if (!state) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 text-sm text-muted-foreground">
          {err ? <span role="alert">{err}</span> : <><Loader2 className="size-4 animate-spin" /> …</>}
        </CardContent>
      </Card>
    );
  }

  const steps = [
    { label: t.setupStepCompany },
    { label: t.setupStepSignIn },
    { label: t.setupStepProviders },
    { label: t.setupStepTemplate },
    { label: t.setupStepPeople },
  ];

  const next = async () => {
    setBusy(true);
    setErr(null);
    try {
      if (step === 0) {
        if (!companyName.trim()) {
          setErr(t.setupCompanyRequired);
          return;
        }
        await save({ companyName: companyName.trim() });
      } else if (step === 1 && state.mode === 'server') {
        await save({ signInMethod });
      } else if (step === 4) {
        if (!companyName.trim()) {
          setErr(t.setupCompanyRequired);
          return;
        }
        await save({ companyName: companyName.trim(), complete: true });
        setFinished(true);
        return;
      }
      setStep((s) => Math.min(4, s + 1));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const enableAiOrg = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api('features', { method: 'PUT', json: { aiOrg: true } });
      setAiOrg(true);
      setState((s) => (s ? { ...s, org: { ...s.org, aiOrg: true } } : s));
      router.refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (finished) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Check className="size-5 text-success" /> {t.setupCompleted}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">{t.setupCompletedHint}</p>
          <div className="flex flex-wrap gap-2">
            <Link href="/" className="inline-flex h-8 items-center rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/85">{t.setupOpenDashboard}</Link>
            <Link href="/office" className="inline-flex h-8 items-center rounded-lg border border-border px-3 text-sm text-foreground hover:bg-secondary">{t.setupOpenOffice}</Link>
          </div>
        </CardContent>
      </Card>
    );
  }

  const configured = state.signIn;
  const methodOptions = [
    { id: '', label: t.setupSignInAutomatic, ok: true },
    { id: 'alb', label: t.setupSignInAlb, ok: configured.alb },
    { id: 'oidc', label: t.setupSignInOidc, ok: configured.oidc },
    { id: 'magic', label: t.setupSignInMagic, ok: configured.magicLink },
  ];
  const anyConfigured = configured.alb || configured.oidc || configured.magicLink;

  return (
    <div className="space-y-4">
      {state.setupCompletedAt && (
        <div role="status" className="rounded-lg border border-border bg-secondary/40 p-3 text-sm">
          {fill(t.setupCompletedOn, { date: new Date(state.setupCompletedAt).toLocaleDateString() })}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label={t.setupWizard}>
        {steps.map((s, i) => (
          <button
            key={s.label}
            type="button"
            role="tab"
            aria-selected={step === i}
            aria-current={step === i ? 'step' : undefined}
            onClick={() => { setStep(i); setErr(null); }}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${step === i ? 'border-primary bg-primary/15 text-foreground' : i < step ? 'border-border text-foreground hover:bg-secondary' : 'border-border text-muted-foreground hover:bg-secondary'}`}
          >
            <span className="grid size-4 place-items-center rounded-full border border-current text-xs">{i < step ? <Check className="size-2.5" /> : i + 1}</span>
            {s.label}
          </button>
        ))}
        <span className="ms-auto text-xs text-muted-foreground">{fill(t.setupProgress, { n: step + 1, total: steps.length })}</span>
      </div>
      {err && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">{err}</div>}

      <Card>
        <CardHeader>
          <CardTitle>{steps[step].label}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {step === 0 && (
            <div className="space-y-2">
              <Label htmlFor="setup-company-name">{t.setupCompanyName}</Label>
              <Input id="setup-company-name" value={companyName} onChange={(e) => setCompanyName(e.target.value)} maxLength={120} />
              <p className="text-xs text-muted-foreground">{t.setupCompanyNameHint}</p>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-3">
              {state.mode === 'personal' ? (
                <p className="text-sm text-muted-foreground">{t.setupSignInPersonal}</p>
              ) : (
                <>
                  <p className="text-sm text-muted-foreground">{t.setupSignInHint}</p>
                  <div className="space-y-2" role="radiogroup" aria-label={t.setupStepSignIn}>
                    {methodOptions.map((m) => (
                      <label key={m.id || 'auto'} className={`flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm ${m.ok ? 'border-border bg-background/40' : 'border-border bg-background/20 text-muted-foreground'}`}>
                        <input type="radio" name="setup-signin-method" value={m.id} checked={signInMethod === m.id} disabled={!m.ok} onChange={() => setSignInMethod(m.id)} />
                        <span>{m.label}</span>
                        {m.id && <span className={`ms-auto rounded border px-1.5 py-0.5 text-xs ${m.ok ? 'border-success/40 text-success' : 'border-border text-muted-foreground'}`}>{m.ok ? t.setupConfigured : t.setupNotConfigured}</span>}
                      </label>
                    ))}
                  </div>
                  {!anyConfigured && <p className="text-xs text-muted-foreground">{t.setupSignInEnvHint}</p>}
                </>
              )}
            </div>
          )}

          {step === 2 && (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">{t.setupProvidersHint}</p>
              <ProvidersSettings projects={projects} />
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              {!aiOrg ? (
                <>
                  <p className="text-sm text-muted-foreground">{t.setupTemplateHint}</p>
                  <div className="rounded-lg border border-border bg-background/40 p-4 text-sm">
                    <p className="text-muted-foreground">{t.setupEnableAiOrgHint}</p>
                    <Button type="button" className="mt-3" disabled={busy} onClick={() => void enableAiOrg()}>
                      {busy ? <Loader2 className="size-4 animate-spin" /> : null}
                      {t.setupEnableAiOrg}
                    </Button>
                  </div>
                </>
              ) : (
                <TemplatesPanel aiOrg onApplied={() => void api<SetupState>('setup').then(apply).catch(() => undefined)} />
              )}
            </div>
          )}

          {step === 4 && (
            <div className="space-y-4">
              {state.mode === 'server' ? (
                <>
                  <p className="text-sm text-muted-foreground">{t.setupPeopleHint}</p>
                  <PeopleCsvImport compact onImported={() => api<SetupState>('setup').then(apply).then(() => undefined)} />
                </>
              ) : (
                <p className="text-sm text-muted-foreground">{t.setupPeoplePersonal}</p>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" disabled={busy || step === 0} onClick={() => { setStep((s) => Math.max(0, s - 1)); setErr(null); }}>{t.setupBack}</Button>
        <Button type="button" disabled={busy} onClick={() => void next()}>
          {busy && <Loader2 className="size-4 animate-spin" />}
          {step === steps.length - 1 ? t.setupFinish : t.setupNext}
        </Button>
      </div>
    </div>
  );
}
