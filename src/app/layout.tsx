import type { Metadata } from 'next';
import { Geist_Mono, Inter, Tajawal } from 'next/font/google';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { LangProvider } from '@/components/dc/lang';
import { Shell, type Theme } from '@/components/dc/shell';
import { dict, type Lang } from '@/lib/i18n';
import { ensureDb } from '@/server/db';
import { isDemo } from '@/server/demo';
import { aiOrgEnabled } from '@/server/features';
import { getPageAuth } from '@/server/auth/page-auth';
import { getInboxCounts } from '@/server/inbox';
import { getCompanyName } from '@/server/setup';
import './globals.css';

const inter = Inter({ variable: '--font-inter', subsets: ['latin'] });
const tajawal = Tajawal({ variable: '--font-tajawal', subsets: ['arabic', 'latin'], weight: ['400', '500', '700'] });
const mono = Geist_Mono({ variable: '--font-geist-mono', subsets: ['latin'] });

export const metadata: Metadata = {
  title: 'DevContinuity',
  description: 'One log for every AI coding agent: Claude Code, Codex, Antigravity, Cursor, Copilot, Cline, Gemini CLI and more',
};

export default async function RootLayout({ children }: LayoutProps<'/'>) {
  const jar = await cookies();
  const lang: Lang = jar.get('dc_lang')?.value === 'ar' ? 'ar' : 'en';
  const theme: Theme = jar.get('dc_theme')?.value === 'light' ? 'light' : 'dark';
  // The menu must render even when the database is not set up yet.
  const boot = await ensureDb()
    .then(async () => ({ aiOrg: await aiOrgEnabled(), companyName: await getCompanyName().catch(() => '') }))
    .catch(() => ({ aiOrg: false, companyName: '' }));
  const aiOrg = boot.aiOrg;
  const pageAuth = await getPageAuth().catch(() => null);
  if (pageAuth?.mode === 'server' && !pageAuth.actor && !pageAuth.pathname.startsWith('/signin')) {
    const error = pageAuth.reason === 'not_invited' ? 'not_invited' : pageAuth.reason === 'disabled' ? 'disabled' : '';
    redirect(error ? `/signin?error=${error}` : `/signin?next=${encodeURIComponent(pageAuth.pathname || '/')}`);
  }
  const inboxCount = pageAuth?.mode === 'server' && pageAuth.actor?.kind === 'user' && pageAuth.actor.userId ? (await getInboxCounts(pageAuth.actor.userId).catch(() => ({ total: 0 }))).total : 0;
  return (
    <html lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'} className={`${theme} ${inter.variable} ${tajawal.variable} ${mono.variable} h-full`}>
      {/* browser extensions (Grammarly) add attributes to body before hydration */}
      <body className="min-h-full" suppressHydrationWarning>
        <LangProvider lang={lang}>
          <Shell t={dict(lang)} lang={lang} theme={theme} aiOrg={aiOrg} demo={isDemo()} auth={pageAuth?.mode === 'server' ? pageAuth.auth : null} perms={pageAuth?.mode === 'server' ? pageAuth.permissions : null} server={pageAuth?.mode === 'server'} inboxCount={inboxCount} companyName={boot.companyName}>
            {children}
          </Shell>
        </LangProvider>
      </body>
    </html>
  );
}
