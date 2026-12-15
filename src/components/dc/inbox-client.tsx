'use client';

import { useState } from 'react';
import { Check, MessageSquare, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { useT } from './lang';

interface Page<T> {
  rows: T[];
  nextCursor: string | null;
}
interface Decision { id: string; kind: string; title: string; question: string; context: string | null; options: string; recommendation: string | null; risk: string | null; createdAt: string }
interface WorkItem { id: string; title: string; description: string | null; roleKey: string | null; result: string | null; stage: 'work' | 'review'; feedback: string[]; updatedAt: string }
interface Mention { id: string; threadId: string | null; snippet: string | null; createdAt: string; readAt: string | null }
export interface InboxClientData {
  counts: { decisions: number; reviews: number; tasks: number; mentions: number; total: number };
  decisions: Page<Decision>;
  reviews: Page<WorkItem>;
  tasks: Page<WorkItem>;
  mentions: Page<Mention>;
}

export function InboxClient({ initial }: { initial: InboxClientData }) {
  const { t } = useT();
  const [data, setData] = useState(initial);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [comments, setComments] = useState<Record<string, string>>({});
  const [answers, setAnswers] = useState<Record<string, string>>({});

  const reload = async (cursor?: string) => {
    setBusy(true);
    setErr(null);
    try {
      const next = await api<InboxClientData>(`inbox?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      setData(next);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const act = async (fn: () => Promise<unknown>, ok = t.inboxActed) => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await fn();
      setMsg(ok);
      await reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const answerDecision = (d: Decision) => {
    const answer = answers[d.id];
    if (!answer) return;
    void act(() => api(`decisions/${d.id}`, { method: 'POST', json: { answer, comment: comments[d.id] || undefined } }));
  };

  const nextCursor = data.decisions.nextCursor ?? data.reviews.nextCursor ?? data.tasks.nextCursor ?? data.mentions.nextCursor;
  const empty = data.counts.total === 0 && data.decisions.rows.length === 0 && data.reviews.rows.length === 0 && data.tasks.rows.length === 0 && data.mentions.rows.length === 0;

  return (
    <div className="space-y-4">
      {err && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">{err}</div>}
      {msg && <div role="status" className="rounded-lg border border-border bg-secondary/40 p-3 text-sm">{msg}</div>}
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-md border border-border bg-secondary px-2 py-0.5 text-xs">{t.inboxDecisions}: {data.counts.decisions}</span>
        <span className="rounded-md border border-border bg-secondary px-2 py-0.5 text-xs">{t.inboxReviews}: {data.counts.reviews}</span>
        <span className="rounded-md border border-border bg-secondary px-2 py-0.5 text-xs">{t.inboxTasks}: {data.counts.tasks}</span>
        <span className="rounded-md border border-border bg-secondary px-2 py-0.5 text-xs">{t.inboxMentions}: {data.counts.mentions}</span>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void reload()} className="ms-auto">
          <RefreshCw className="size-3.5" /> {t.inboxRefresh}
        </Button>
      </div>
      {empty && <p className="text-sm text-muted-foreground">{t.inboxEmpty}</p>}

      {data.decisions.rows.length > 0 && (
        <Card>
          <CardHeader><CardTitle>{t.inboxDecisions}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {data.decisions.rows.map((d) => {
              const opts = (() => { try { return JSON.parse(d.options) as { id: string; label: string }[]; } catch { return []; } })();
              return (
                <div key={d.id} className="space-y-2 rounded-lg border border-border p-3">
                  <div className="font-medium text-foreground">{d.title}</div>
                  <div className="text-sm text-muted-foreground">{d.question}</div>
                  {d.context && <div className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-background/50 p-2 text-xs text-muted-foreground">{d.context}</div>}
                  <div className="flex flex-wrap items-center gap-2">
                    <select value={answers[d.id] ?? ''} onChange={(e) => setAnswers({ ...answers, [d.id]: e.target.value })} className="h-8 rounded-lg border border-input bg-background px-2 text-sm">
                      <option value="">—</option>
                      {opts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                    </select>
                    <input value={comments[d.id] ?? ''} onChange={(e) => setComments({ ...comments, [d.id]: e.target.value })} placeholder={t.inboxCommentPlaceholder} className="h-8 min-w-48 flex-1 rounded-lg border border-input bg-background px-2 text-sm" />
                    <Button type="button" size="sm" disabled={busy || !answers[d.id]} onClick={() => answerDecision(d)}><Check className="size-4" /> {t.inboxAnswer}</Button>
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {data.reviews.rows.length > 0 && (
        <Card>
          <CardHeader><CardTitle>{t.inboxReviews}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {data.reviews.rows.map((w) => (
              <div key={w.id} className="space-y-2 rounded-lg border border-border p-3">
                <div className="font-medium text-foreground">{w.title}{w.roleKey ? <span className="ms-2 text-xs text-muted-foreground">{w.roleKey}</span> : null}</div>
                {w.result && <div className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-background/50 p-2 text-xs text-muted-foreground">{w.result}</div>}
                <Textarea value={comments[w.id] ?? ''} onChange={(e) => setComments({ ...comments, [w.id]: e.target.value })} placeholder={t.inboxCommentPlaceholder} rows={2} />
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" disabled={busy} onClick={() => void act(() => api(`inbox/tasks/${w.id}/result`, { method: 'POST', json: { action: 'approve', comment: comments[w.id] || undefined } }))}><Check className="size-4" /> {t.inboxApprove}</Button>
                  <Button type="button" size="sm" variant="outline" disabled={busy || !(comments[w.id] ?? '').trim()} onClick={() => void act(() => api(`inbox/tasks/${w.id}/result`, { method: 'POST', json: { action: 'request_changes', comment: comments[w.id] } }))}>
                    <MessageSquare className="size-4" /> {t.inboxRequestChanges}
                  </Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {data.tasks.rows.length > 0 && (
        <Card>
          <CardHeader><CardTitle>{t.inboxTasks}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {data.tasks.rows.map((w) => (
              <div key={w.id} className="space-y-2 rounded-lg border border-border p-3">
                <div className="font-medium text-foreground">{w.title}{w.roleKey ? <span className="ms-2 text-xs text-muted-foreground">{w.roleKey}</span> : null}</div>
                {w.description && <div className="whitespace-pre-wrap text-sm text-muted-foreground">{w.description}</div>}
                {w.feedback.length > 0 && <ul className="list-disc space-y-1 ps-5 text-xs text-muted-foreground">{w.feedback.map((f, i) => <li key={i}>{f}</li>)}</ul>}
                <Textarea value={comments[w.id] ?? ''} onChange={(e) => setComments({ ...comments, [w.id]: e.target.value })} placeholder={t.inboxResultPlaceholder} rows={3} />
                <Button type="button" size="sm" disabled={busy || !(comments[w.id] ?? '').trim()} onClick={() => void act(() => api(`inbox/tasks/${w.id}/result`, { method: 'POST', json: { action: 'submit', result: comments[w.id] } }))}>
                  <Check className="size-4" /> {t.inboxSubmit}
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {data.mentions.rows.length > 0 && (
        <Card>
          <CardHeader className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>{t.inboxMentions}</CardTitle>
            <Button type="button" size="sm" variant="outline" disabled={busy || data.counts.mentions === 0} onClick={() => void act(() => api('inbox/mentions/read-all', { method: 'POST' }))}>{t.inboxMarkAllRead}</Button>
          </CardHeader>
          <CardContent className="space-y-2">
            {data.mentions.rows.map((m) => (
              <div key={m.id} className="flex flex-wrap items-start gap-2 rounded-lg border border-border p-2 text-sm">
                <span className="min-w-0 flex-1 whitespace-pre-wrap">{m.snippet ?? ''}</span>
                <span className="text-xs text-muted-foreground">{new Date(m.createdAt).toLocaleString()}</span>
                {!m.readAt && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void act(() => api(`inbox/mentions/${m.id}/read`, { method: 'POST' }))}>{t.inboxMarkRead}</Button>}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {nextCursor && (
        <div className="flex justify-end">
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void reload(nextCursor)}>{t.inboxNext}</Button>
        </div>
      )}
    </div>
  );
}
