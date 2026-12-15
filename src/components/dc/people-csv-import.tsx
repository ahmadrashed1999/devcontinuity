'use client';

import { useState } from 'react';
import { Check, FileSpreadsheet, Loader2, Upload } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useT } from './lang';

interface ImportRow {
  row: number;
  email: string;
  name: string;
  department: string;
  title: string;
  manager: string | null;
  action: 'create' | 'update' | 'unchanged' | 'error';
  roleKey: string | null;
  roleTitle: string | null;
  userExists: boolean;
  errors: string[];
  warnings: string[];
}
interface ImportResult {
  ok: boolean;
  dryRun: boolean;
  total: number;
  valid: number;
  errors: number;
  createdUsers: number;
  createdRoles: number;
  updatedRoles: number;
  createdDepartments: number;
  rows: ImportRow[];
}

const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k] ?? ''));
const EXAMPLE = 'name,email,department,title,manager\nDana Ali,dana@example.com,Marketing,Content Writer,manager@example.com\nOmar Hassan,omar@example.com,Engineering,Backend Developer,dana@example.com';

export function PeopleCsvImport({ onImported, compact = false }: { onImported?: () => Promise<void> | void; compact?: boolean }) {
  const { t } = useT();
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const updateCsv = (v: string) => {
    setCsv(v);
    setPreview(null);
    setResult(null);
    setErr(null);
  };

  const loadFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      updateCsv(await file.text());
      setFileName(file.name);
    } catch {
      setErr(t.csvNoCsv);
    }
  };

  const run = async (dryRun: boolean) => {
    if (!csv.trim()) {
      setErr(t.csvNoCsv);
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const r = await api<ImportResult>('people/import', { method: 'POST', json: { csv, dryRun } });
      if (dryRun) {
        setPreview(r);
        setResult(null);
      } else {
        setResult(r);
        if (r.ok) {
          setPreview(null);
          await onImported?.();
        }
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const shown = result ?? preview;
  const statusLabel = (a: ImportRow['action']) => (a === 'create' ? t.csvStatusCreate : a === 'update' ? t.csvStatusUpdate : a === 'unchanged' ? t.csvStatusUnchanged : t.csvStatusError);
  const statusClass = (a: ImportRow['action']) => (a === 'create' ? 'border-success/40 text-success' : a === 'update' ? 'border-warning/40 text-warning' : a === 'error' ? 'border-danger/40 text-danger' : 'border-border text-muted-foreground');

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t.csvTitle}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">{t.csvSubtitle}</p>
        {!compact && <p className="text-xs text-muted-foreground" dir="ltr">name,email,department,title,manager</p>}
        {err && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">{err}</div>}
        {result?.ok && (
          <div role="status" className="flex items-start gap-2 rounded-lg border border-success/30 bg-success/10 p-3 text-sm">
            <Check className="mt-0.5 size-4 shrink-0 text-success" />
            <span>{fill(t.csvImported, { users: result.createdUsers, roles: result.createdRoles, updated: result.updatedRoles, departments: result.createdDepartments })}</span>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border px-3 text-xs text-foreground hover:bg-secondary">
            <FileSpreadsheet className="size-3.5" />
            {t.csvChooseFile}
            <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => void loadFile(e.target.files?.[0])} />
          </label>
          {fileName && <span className="font-mono text-xs text-muted-foreground" dir="ltr">{fileName}</span>}
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { setFileName(''); updateCsv(EXAMPLE); }}>{t.csvExample}</Button>
          {csv && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { setFileName(''); updateCsv(''); }}>{t.csvClear}</Button>}
        </div>
        <textarea
          value={csv}
          onChange={(e) => updateCsv(e.target.value)}
          placeholder={t.csvPlaceholder}
          aria-label={t.csvTitle}
          rows={compact ? 5 : 7}
          dir="ltr"
          spellCheck={false}
          className="w-full rounded-lg border border-input bg-background p-2 font-mono text-xs"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" disabled={busy || !csv.trim()} onClick={() => void run(true)}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t.csvPreview}
          </Button>
          <Button type="button" size="sm" disabled={busy || !preview?.ok} onClick={() => void run(false)}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
            {t.csvImport}
          </Button>
          {preview && !preview.ok && <span className="text-xs text-danger">{t.csvFixErrors}</span>}
        </div>
        {shown && (
          <div className="space-y-2 rounded-lg border border-border bg-background/40 p-3">
            <div className="text-xs text-muted-foreground">{fill(t.csvPreviewSummary, { total: shown.total, valid: shown.valid, errors: shown.errors })}</div>
            <div className="space-y-1.5">
              {shown.rows.map((r) => (
                <div key={`${r.row}-${r.email}`} className="rounded-md border border-border bg-card p-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-muted-foreground">{t.csvRow} {r.row}</span>
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] ${statusClass(r.action)}`}>{statusLabel(r.action)}</span>
                    <span className="font-medium text-foreground">{r.name || '—'}</span>
                    <span className="font-mono text-muted-foreground" dir="ltr">{r.email}</span>
                    {r.roleKey && <span className="ms-auto font-mono text-[10px] text-muted-foreground" dir="ltr">{r.roleKey}</span>}
                  </div>
                  <div className="mt-1 text-muted-foreground">{r.department} · {r.title}{r.manager ? ` · ${r.manager}` : ''}</div>
                  {r.errors.length > 0 && <ul className="mt-1 list-disc space-y-0.5 ps-5 text-danger">{r.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
                  {r.warnings.length > 0 && <ul className="mt-1 list-disc space-y-0.5 ps-5 text-warning">{r.warnings.map((e, i) => <li key={i}>{e}</li>)}</ul>}
                </div>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
