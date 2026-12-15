import { redirect } from 'next/navigation';
import { SignInForm } from '@/components/dc/auth-ui';
import { getPageAuth } from '@/server/auth/page-auth';
import { serverMode } from '@/server/config';
import { oidcConfigured } from '@/server/auth/oidc';
import { smtpConfigured } from '@/server/auth/magic';
import { ensureDb } from '@/server/db';

export const dynamic = 'force-dynamic';

export default async function SignInPage({ searchParams }: PageProps<'/signin'>) {
  // Personal mode has no sign-in screen: one local owner, zero setup.
  if (!serverMode()) redirect('/');
  await ensureDb();
  const sp = await searchParams;
  const error = typeof sp.error === 'string' ? sp.error : undefined;
  const nextRaw = typeof sp.next === 'string' ? sp.next : '/';
  const next = nextRaw.startsWith('/') && !nextRaw.startsWith('//') ? nextRaw : '/';
  const auth = await getPageAuth();
  return (
    <SignInForm
      methods={{ mode: 'server', alb: !!process.env.DEVCONTINUITY_ALB_ARN?.trim(), oidc: oidcConfigured(), magicLink: smtpConfigured() }}
      error={error}
      reason={auth.reason}
      next={next}
      signedIn={auth.auth ? { email: auth.auth.email ?? auth.auth.label, name: auth.auth.name, breakglass: auth.auth.breakglass } : null}
    />
  );
}
