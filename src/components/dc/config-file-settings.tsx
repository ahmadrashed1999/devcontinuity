'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Check, Copy, Download, Eye, FileUp, Loader2, Upload } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useT } from './lang';

interface ConfigChange {
  entity: string;
  key: string;
  action: 'create' | 'update' | 'remove';
  changes: { field: string; from: string; to: string }[];
}
interface ConfigPreview {
  hash: string;
  summary: { create: number; update: number; remove: number; unchanged: number };
  changes: ConfigChange[];
  warnings: string[];
  normalized: unknown;
}
interface ApplyResult {
  summary: { create: number; update: number; remove: number; unchanged: number };
  changedRoles: number;
}

const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k] ?? ''));

export function ConfigFileSettings({ aiOrg }: { aiOrg: boolean }) {
  const { t } = useT();
  const [yaml, setYaml] = useState('');
  const [preview, setPreview] = useState<ConfigPreview | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api<{ yaml: string }>('org/config');
      setYaml(r.yaml);
      setPreview(null);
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

  const updateYaml = (v: string) => {
    setYaml(v);
    setPreview(null);
    setMsg(null);
    setErr(null);
  };

  const runPreview = async () => {
    setBusy('preview');
    setErr(null);
    setMsg(null);
    try {
      const r = await api<ConfigPreview>('org/config/preview', { method: 'POST', json: { yaml } });
      setPreview(r);
    } catch (e) {
      setPreview(null);
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const apply = async () => {
    if (!preview) return;
    setBusy('apply');
    setErr(null);
    setMsg(null);
    try {
      const r = await api<ApplyResult>('org/config/apply', { method: 'POST', json: { yaml, hash: preview.hash } });
      setMsg(fill(t.configApplied, r.summary));
      setPreview(null);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(yaml);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  const loadFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      updateYaml(await file.text());
    } catch {
      setErr(t.configResetPreview);
    }
  };

  const entityLabel = (e: string) => {
    const map: Record<string, keyof typeof t> = {
      company: 'configEntityCompany', budget: 'configEntityBudget', policy: 'configEntityPolicy',
      department: 'configEntityDepartment', person: 'configEntityPerson', agent: 'configEntityAgent', role: 'configEntityRole',
    };
    const k = map[e];
    return k ? (t[k] as string) : e;
  };
  const actionLabel = (a: ConfigChange['action']) => (a === 'create' ? t.configActionCreate : a === 'update' ? t.configActionUpdate : t.configActionRemove);
  const actionClass = (a: ConfigChange['action']) => (a === 'create' ? 'border-success/40 text-success' : a === 'update' ? 'border-warning/40 text-warning' : 'border-danger/40 text-danger');

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t.configSubtitle}</p>
      {err && <div role="alert" className="whitespace-pre-wrap rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">{err}</div>}
      {msg && <div role="status" className="rounded-lg border border-border bg-secondary/40 p-3 text-sm">{msg}</div>}
      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{t.configTitle}</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs hover:bg-secondary">
              <FileUp className="size-3.5" />
              {t.configUpload}
              <input type="file" accept=".yaml,.yml,text/yaml,application/yaml" className="sr-only" onChange={(e) => void loadFile(e.target.files?.[0])} />
            </label>
            <Button type="button" size="sm" variant="outline" disabled={!!busy} onClick={() => void load()}>
              <Download className="size-3.5" /> {t.configExport}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={!yaml || !!busy} onClick={() => void copy()}>
              {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />} {copied ? t.configCopied : t.configCopy}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <textarea
            value={yaml}
            onChange={(e) => updateYaml(e.target.value)}
            aria-label={t.configTitle}
            rows={18}
            dir="ltr"
            spellCheck={false}
            className="w-full rounded-lg border border-input bg-background p-3 font-mono text-xs leading-relaxed"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="outline" disabled={!!busy || !yaml.trim()} onClick={() => void runPreview()}>
              {busy === 'preview' ? <Loader2 className="size-3.5 animate-spin" /> : <Eye className="size-3.5" />}
              {t.configPreview}
            </Button>
            <Button type="button" size="sm" disabled={!!busy || !preview} onClick={() => void apply()}>
              {busy === 'apply' ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
              {t.configApply}
            </Button>
            <span className="text-xs text-muted-foreground">{t.configApplyHint}</span>
          </div>
        </CardContent>
      </Card>

      {preview && (
        <Card>
          <CardHeader>
            <CardTitle>{t.configChanges}</CardTitle>
            <div className="text-xs text-muted-foreground">{fill(t.configSummary, preview.summary)}</div>
          </CardHeader>
          <CardContent className="space-y-3">
            {preview.warnings.length > 0 && (
              <div className="rounded-lg border border-border bg-secondary/30 p-3 text-xs text-muted-foreground">
                <div className="mb-1 font-medium text-foreground">{t.configWarnings}</div>
                <ul className="list-disc space-y-0.5 ps-5">{preview.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
              </div>
            )}
            {preview.changes.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t.configNoChanges}</p>
            ) : (
              <div className="space-y-2">
                {preview.changes.map((c, i) => (
                  <div key={`${c.entity}-${c.key}-${i}`} className="rounded-lg border border-border bg-background/40 p-3 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">{entityLabel(c.entity)}</span>
                      <span className="font-mono font-medium text-foreground" dir="ltr">{c.key}</span>
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] ${actionClass(c.action)}`}>{actionLabel(c.action)}</span>
                    </div>
                    <ul className="mt-1.5 space-y-1 text-muted-foreground">
                      {c.changes.map((ch, j) => (
                        <li key={j} className="break-words">
                          {fill(t.configFromTo, { field: ch.field, from: ch.from || t.configEmptyValue, to: ch.to || t.configEmptyValue })}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
