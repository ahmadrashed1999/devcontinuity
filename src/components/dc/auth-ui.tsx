'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { KeyRound, LogIn, Mail } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useT } from './lang';

export interface SignInMethods {
  mode: 'personal' | 'server';
  alb: boolean;
  oidc: boolean;
  magicLink: boolean;
}

export interface SignInFormProps {
  methods: SignInMethods;
  error?: string;
  reason?: string;
  next: string;
  signedIn?: { email: string; name?: string; breakglass?: boolean } | null;
}

const fill = (s: string, v: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? '');

export function SignInForm({ methods, error, reason, next, signedIn }: SignInFormProps) {
  const { t, lang } = useT();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const errorKey: Record<string, string> = {
    not_invited: t.signInNotInvited,
    disabled: t.signInDisabled,
    magic_invalid: t.signInMagicInvalid,
    oidc_failed: t.signInOidcFailed,
    oidc_not_configured: t.signInOidcNotConfigured,
    magic_unavailable: t.signInMagicUnavailable,
  };
  const message = err ?? (error ? errorKey[error] ?? null : null) ?? (reason ? errorKey[reason] ?? null : null);

  const setLang = (l: string) => {
    document.cookie = `dc_lang=${l}; path=/; max-age=31536000; samesite=strict`;
    router.refresh();
  };

  const signOut = async () => {
    try {
      await api('auth/signout', { method: 'POST' });
    } catch {
      /* already signed out */
    }
    router.push('/signin');
    router.refresh();
  };

  const sendLink = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      await api('auth/magic/request', { method: 'POST', json: { email } });
      setSent(true);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-4 p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="grid size-9 place-items-center rounded-lg bg-primary text-primary-foreground">
            <KeyRound className="size-4" />
          </div>
          <span className="text-lg font-semibold text-foreground">DevContinuity</span>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={() => setLang(lang === 'en' ? 'ar' : 'en')}>
          {lang === 'en' ? 'العربية' : 'English'}
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t.signInTitle}</CardTitle>
          <CardDescription>{signedIn ? fill(t.signInAlready, { email: signedIn.email }) : t.signInSubtitle}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {message && (
            <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-foreground">
              {message}
            </div>
          )}

          {signedIn ? (
            <div className="flex flex-wrap gap-2">
              <Link href={next} className={cn(buttonVariants({ variant: 'default' }))}>
                {t.signInContinue}
              </Link>
              {!signedIn.breakglass && (
                <Button type="button" variant="outline" onClick={() => void signOut()}>
                  {t.signOut}
                </Button>
              )}
            </div>
          ) : (
            <>
              {methods.oidc && (
                <a href={`/api/auth/oidc/start?next=${encodeURIComponent(next)}`} className={cn(buttonVariants({ variant: 'default' }), 'w-full')}>
                  <LogIn className="size-4" />
                  {t.signInWithSso}
                </a>
              )}

              {methods.alb && !methods.oidc && !methods.magicLink && (
                <p className="text-sm text-muted-foreground">{t.signInAlbHint}</p>
              )}

              {methods.magicLink ? (
                sent ? (
                  <p className="rounded-lg border border-border bg-secondary/40 p-3 text-sm text-foreground" role="status">
                    {t.signInLinkSent}
                  </p>
                ) : (
                  <form onSubmit={(e) => void sendLink(e)} className="space-y-2">
                    <Label htmlFor="signin-email">{t.signInEmail}</Label>
                    <Input id="signin-email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" dir="ltr" />
                    <Button type="submit" variant={methods.oidc ? 'outline' : 'default'} className="w-full" disabled={busy}>
                      <Mail className="size-4" />
                      {t.signInSendLink}
                    </Button>
                  </form>
                )
              ) : (
                !methods.oidc && !methods.alb && <p className="text-sm text-muted-foreground">{t.signInMagicUnavailable}</p>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
