'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { useT } from './lang';

interface PolicyData {
  mode: string;
  companyMode: 'summaries' | 'full';
  userMode: 'summaries' | 'full' | null;
  effectiveMode: 'summaries' | 'full';
  canManage?: boolean;
}

export function ConnectorSettings() {
  const { t } = useT();
  const [data, setData] = useState<PolicyData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setData(await api<PolicyData>('connector/policy'));
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void load();
  }, [load]);

  const saveCompany = async (mode: string) => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await api('connector/company-policy', { method: 'PUT', json: { mode } });
      setMsg(t.connectorSaved);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveMine = async (mode: string) => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await api('connector/preferences', { method: 'PUT', json: { mode: mode === 'inherit' ? null : mode } });
      setMsg(t.connectorSaved);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return (
      <Card>
        <CardContent className="text-sm text-muted-foreground">{err ? <span role="alert">{err}</span> : '…'}</CardContent>
      </Card>
    );
  }

  const label = (m: string) => (m === 'summaries' ? t.connectorSummaries : t.connectorFull);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t.connectorSubtitle}</p>
      {err && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">{err}</div>}
      {msg && <div role="status" className="rounded-lg border border-border bg-secondary/40 p-3 text-sm">{msg}</div>}

      <Card>
        <CardHeader>
          <CardTitle>{t.connectorCompanyPolicy}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {data.canManage ? (
            <div className="flex flex-wrap items-end gap-2">
              <div className="space-y-1">
                <Label htmlFor="company-capture-mode">{t.connectorCompanyPolicy}</Label>
                <select
                  id="company-capture-mode"
                  value={data.companyMode}
                  disabled={busy}
                  onChange={(e) => void saveCompany(e.target.value)}
                  className="h-8 rounded-lg border border-input bg-background px-2 text-sm"
                >
                  <option value="full">{t.connectorFull}</option>
                  <option value="summaries">{t.connectorSummaries}</option>
                </select>
              </div>
            </div>
          ) : (
            <p className="text-sm text-foreground">{label(data.companyMode)}</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t.connectorMyPreference}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="my-capture-mode">{t.connectorMyPreference}</Label>
            <select
              id="my-capture-mode"
              value={data.userMode ?? 'inherit'}
              disabled={busy}
              onChange={(e) => void saveMine(e.target.value)}
              className="h-8 rounded-lg border border-input bg-background px-2 text-sm"
            >
              <option value="inherit">{t.connectorInherit}</option>
              <option value="summaries">{t.connectorSummaries}</option>
              {data.companyMode !== 'summaries' && <option value="full">{t.connectorFull}</option>}
            </select>
          </div>
          <p className="text-sm text-muted-foreground">{t.connectorEffective.replace('{mode}', label(data.effectiveMode))}</p>
          <div className="rounded-lg border border-border bg-secondary/30 p-3 text-sm text-muted-foreground">
            <p>{t.connectorMachineHint}</p>
            <p className="mt-1">{t.connectorPrivateNote}</p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
