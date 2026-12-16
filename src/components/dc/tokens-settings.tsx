'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Check, Copy, KeyRound, Loader2, Plus } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { fmtDate } from '@/lib/format';
import { useT } from './lang';

interface ApiTokenRow {
  id: string;
  name: string;
  kind: string;
  last4: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

const kindKey: Record<string, 'tokenKindUser' | 'tokenKindConnector' | 'tokenKindAgent'> = { user: 'tokenKindUser', connector: 'tokenKindConnector', agent: 'tokenKindAgent' };

export function ApiTokensSettings() {
  const { t } = useT();
  const [rows, setRows] = useState<ApiTokenRow[] | null>(null);
  const [breakglass, setBreakglass] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [name, setName] = useState('');
  // ?kind=connector: the home page's "Create my connector token" button.
  const wanted = useSearchParams().get('kind');
  const [kind, setKind] = useState(wanted === 'connector' || wanted === 'agent' ? wanted : 'user');
  const [expiresAt, setExpiresAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api<{ tokens: ApiTokenRow[]; breakglass?: boolean }>('tokens');
      setRows(r.tokens);
      setBreakglass(!!r.breakglass);
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
      setRows([]);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void load();
  }, [load]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setCreated(null);
    setCopied(false);
    try {
      const r = await api<{ token: string }>('tokens', { method: 'POST', json: { name, kind, expiresAt: expiresAt || undefined } });
      setCreated(r.token);
      setName('');
      setExpiresAt('');
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    setBusy(true);
    setErr(null);
    try {
      await api(`tokens/${id}`, { method: 'DELETE' });
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t.tokensSubtitle}</p>
      {err && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">{err}</div>}

      {breakglass ? (
        <div className="rounded-lg border border-border bg-secondary/40 p-3 text-sm">{t.tokenBreakglassHint}</div>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{t.tokenCreate}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <form onSubmit={(e) => void create(e)} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="space-y-1">
                <Label htmlFor="token-name">{t.tokenName}</Label>
                <Input id="token-name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="token-kind">{t.tokenKind}</Label>
                <select id="token-kind" value={kind} onChange={(e) => setKind(e.target.value)} className="h-8 w-full rounded-lg border border-input bg-background px-2 text-sm">
                  <option value="user">{t.tokenKindUser}</option>
                  <option value="connector">{t.tokenKindConnector}</option>
                  <option value="agent">{t.tokenKindAgent}</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="token-expires">{t.tokenExpires}</Label>
                <Input id="token-expires" type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
              </div>
              <div className="flex items-end">
                <Button type="submit" disabled={busy} className="w-full">
                  <Plus className="size-4" />
                  {t.tokenCreate}
                </Button>
              </div>
            </form>
            {created && (
              <div className="space-y-2 rounded-lg border border-primary/40 bg-primary/10 p-3">
                <div className="text-sm font-medium">{t.tokenCreatedOnce}</div>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="min-w-0 flex-1 break-all rounded-md border border-border bg-background p-2 font-mono text-xs" dir="ltr">{created}</code>
                  <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
                    {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                    {copied ? t.tokenCopied : t.tokenCopy}
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {rows === null ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> …</div>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t.tokenEmpty}</p>
      ) : (
        <div className="space-y-2">
          {rows.map((r) => (
            <Card key={r.id}>
              <CardContent className="flex flex-wrap items-center gap-3 py-1">
                <KeyRound className="size-4 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">{r.name}</span>
                    <span className="rounded-md border border-border bg-secondary px-1.5 py-0.5 text-xs">{t[kindKey[r.kind] ?? 'tokenKindUser']}</span>
                    {r.revokedAt && <span className="rounded-md border border-destructive/40 bg-destructive/10 px-1.5 py-0.5 text-xs">{t.tokenRevoked}</span>}
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span className="font-mono" dir="ltr">••••{r.last4}</span>
                    <span>{t.tokenCreated}: {fmtDate(r.createdAt)}</span>
                    <span>{t.tokenLastUsed}: {r.lastUsedAt ? fmtDate(r.lastUsedAt) : t.tokenNever}</span>
                    <span>{t.tokenExpires}: {r.expiresAt ? fmtDate(r.expiresAt) : t.tokenNever}</span>
                  </div>
                </div>
                {!r.revokedAt && (
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void revoke(r.id)}>
                    {t.tokenRevoke}
                  </Button>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
