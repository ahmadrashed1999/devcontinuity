'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { useT } from './lang';

interface ChannelsData {
  mode: string;
  company: { canManage: boolean; slack: boolean; teams: boolean; slackConfigured: boolean; teamsConfigured: boolean };
  user: { slack: boolean; teams: boolean; email: boolean; slackConfigured: boolean; teamsConfigured: boolean; emailAvailable: boolean };
}

const inputCls = 'h-8 w-full rounded-lg border border-input bg-background px-2 text-sm';

export function NotifySettings() {
  const { t } = useT();
  const [data, setData] = useState<ChannelsData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [company, setCompany] = useState({ slackUrl: '', teamsUrl: '', slack: false, teams: false });
  const [mine, setMine] = useState({ slackUrl: '', teamsUrl: '', slack: false, teams: false, email: false });

  const apply = (d: ChannelsData) => {
    setData(d);
    setCompany({ slackUrl: '', teamsUrl: '', slack: d.company.slack, teams: d.company.teams });
    setMine({ slackUrl: '', teamsUrl: '', slack: d.user.slack, teams: d.user.teams, email: d.user.email });
  };

  const load = useCallback(async () => {
    try {
      const d = await api<ChannelsData>('notify/channels');
      apply(d);
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void load();
  }, [load]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await fn();
      setMsg(t.notifySaved);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveCompany = () =>
    run(() =>
      api('notify/company', {
        method: 'PUT',
        json: {
          ...(company.slackUrl.trim() ? { slackUrl: company.slackUrl.trim() } : {}),
          ...(company.teamsUrl.trim() ? { teamsUrl: company.teamsUrl.trim() } : {}),
          slack: company.slack,
          teams: company.teams,
        },
      }),
    );

  const saveMine = () =>
    run(() =>
      api('notify/me', {
        method: 'PUT',
        json: {
          ...(mine.slackUrl.trim() ? { slackUrl: mine.slackUrl.trim() } : {}),
          ...(mine.teamsUrl.trim() ? { teamsUrl: mine.teamsUrl.trim() } : {}),
          slack: mine.slack,
          teams: mine.teams,
          email: mine.email,
        },
      }),
    );

  if (!data) {
    return (
      <Card>
        <CardContent className="text-sm text-muted-foreground">{err ? <span role="alert">{err}</span> : '…'}</CardContent>
      </Card>
    );
  }

  if (data.mode !== 'server') {
    return <p className="text-sm text-muted-foreground">{t.notifyPersonalUnavailable}</p>;
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t.notificationsSubtitle}</p>
      {err && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">{err}</div>}
      {msg && <div role="status" className="rounded-lg border border-border bg-secondary/40 p-3 text-sm">{msg}</div>}

      {data.company.canManage && (
        <Card>
          <CardHeader>
            <CardTitle>{t.notifyCompany}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{t.notifyCompanyHint}</p>
            <div className="space-y-2 rounded-lg border border-border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor="notify-company-slack">{t.notifyChannelSlack}</Label>
                <span className="text-xs text-muted-foreground">{data.company.slackConfigured ? t.notifyConfigured : t.notifyNotConfigured}</span>
              </div>
              <input
                id="notify-company-slack"
                type="url"
                dir="ltr"
                value={company.slackUrl}
                onChange={(e) => setCompany({ ...company, slackUrl: e.target.value, slack: e.target.value.trim() ? true : company.slack })}
                placeholder={t.notifySlackUrl}
                className={inputCls}
              />
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={company.slack} onChange={(e) => setCompany({ ...company, slack: e.target.checked })} disabled={!data.company.slackConfigured && !company.slackUrl.trim()} />
                  {t.notifyEnabled}
                </label>
                {data.company.slackConfigured && (
                  <button type="button" disabled={busy} onClick={() => void run(() => api('notify/company', { method: 'PUT', json: { slackUrl: '' } }))} className="text-xs text-danger hover:underline disabled:opacity-50">
                    {t.notifyRemoveWebhook}
                  </button>
                )}
              </div>
            </div>
            <div className="space-y-2 rounded-lg border border-border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor="notify-company-teams">{t.notifyChannelTeams}</Label>
                <span className="text-xs text-muted-foreground">{data.company.teamsConfigured ? t.notifyConfigured : t.notifyNotConfigured}</span>
              </div>
              <input
                id="notify-company-teams"
                type="url"
                dir="ltr"
                value={company.teamsUrl}
                onChange={(e) => setCompany({ ...company, teamsUrl: e.target.value, teams: e.target.value.trim() ? true : company.teams })}
                placeholder={t.notifyTeamsUrl}
                className={inputCls}
              />
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={company.teams} onChange={(e) => setCompany({ ...company, teams: e.target.checked })} disabled={!data.company.teamsConfigured && !company.teamsUrl.trim()} />
                  {t.notifyEnabled}
                </label>
                {data.company.teamsConfigured && (
                  <button type="button" disabled={busy} onClick={() => void run(() => api('notify/company', { method: 'PUT', json: { teamsUrl: '' } }))} className="text-xs text-danger hover:underline disabled:opacity-50">
                    {t.notifyRemoveWebhook}
                  </button>
                )}
              </div>
            </div>
            <p className="text-xs text-muted-foreground">{t.notifyLeaveEmpty}</p>
            <Button type="button" size="sm" disabled={busy} onClick={() => void saveCompany()}>{t.notifySave}</Button>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t.notifyMy}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{t.notifyMyHint}</p>
          <div className="space-y-2 rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="notify-my-slack">{t.notifyChannelSlack}</Label>
              <span className="text-xs text-muted-foreground">{data.user.slackConfigured ? t.notifyConfigured : t.notifyNotConfigured}</span>
            </div>
            <input
              id="notify-my-slack"
              type="url"
              dir="ltr"
              value={mine.slackUrl}
              onChange={(e) => setMine({ ...mine, slackUrl: e.target.value, slack: e.target.value.trim() ? true : mine.slack })}
              placeholder={t.notifySlackUrl}
              className={inputCls}
            />
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={mine.slack} onChange={(e) => setMine({ ...mine, slack: e.target.checked })} disabled={!data.user.slackConfigured && !mine.slackUrl.trim()} />
                {t.notifyEnabled}
              </label>
              {data.user.slackConfigured && (
                <button type="button" disabled={busy} onClick={() => void run(() => api('notify/me', { method: 'PUT', json: { slackUrl: '' } }))} className="text-xs text-danger hover:underline disabled:opacity-50">
                  {t.notifyRemoveWebhook}
                </button>
              )}
            </div>
          </div>
          <div className="space-y-2 rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="notify-my-teams">{t.notifyChannelTeams}</Label>
              <span className="text-xs text-muted-foreground">{data.user.teamsConfigured ? t.notifyConfigured : t.notifyNotConfigured}</span>
            </div>
            <input
              id="notify-my-teams"
              type="url"
              dir="ltr"
              value={mine.teamsUrl}
              onChange={(e) => setMine({ ...mine, teamsUrl: e.target.value, teams: e.target.value.trim() ? true : mine.teams })}
              placeholder={t.notifyTeamsUrl}
              className={inputCls}
            />
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={mine.teams} onChange={(e) => setMine({ ...mine, teams: e.target.checked })} disabled={!data.user.teamsConfigured && !mine.teamsUrl.trim()} />
                {t.notifyEnabled}
              </label>
              {data.user.teamsConfigured && (
                <button type="button" disabled={busy} onClick={() => void run(() => api('notify/me', { method: 'PUT', json: { teamsUrl: '' } }))} className="text-xs text-danger hover:underline disabled:opacity-50">
                  {t.notifyRemoveWebhook}
                </button>
              )}
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={mine.email} onChange={(e) => setMine({ ...mine, email: e.target.checked })} disabled={!data.user.emailAvailable} />
            {t.notifyEmail}
          </label>
          <p className="text-xs text-muted-foreground">{t.notifyLeaveEmpty}</p>
          <Button type="button" size="sm" disabled={busy} onClick={() => void saveMine()}>{t.notifySave}</Button>
        </CardContent>
      </Card>
    </div>
  );
}
