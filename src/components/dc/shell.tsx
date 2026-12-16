'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { Archive, ArrowRightLeft, BarChart3, Bot, Building, DollarSign, FileDiff, Home, Inbox, Languages, Library, ListChecks, LogOut, Menu, MessagesSquare, Moon, Network, Radio, Search, Send, Settings, Sparkles, Store, Sun, UserRound, X } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { Dict, Lang } from '@/lib/i18n';
import { KillSwitch, NotificationBell } from './common';

export type Theme = 'dark' | 'light';
type Key = keyof Dict;
/** A page inside a destination; shown as a section tab when the destination has more than one. */
type Sub = { href: string; key: Key; exact?: boolean };
type Dest = { key: Key; icon: typeof Home; pages: Sub[]; badge?: number };
type ShellAuth = { label: string; name?: string; email?: string; isAdmin: boolean; breakglass?: boolean } | null;
type ShellPerms = { admin: boolean; people: boolean; org: boolean; costs: boolean; audit: boolean; tokens: boolean; write: boolean } | null;
type NavOpts = { aiOrg: boolean; server: boolean; canSetup: boolean; inboxCount: number };
type Group = { key: Key; items: Dest[] };

const one = (href: string, key: Key, exact?: boolean): Sub[] => [{ href, key, exact }];

/** The information architecture from docs/design/ux-audit.md §1: six groups, at most 17 destinations. Old URLs stay; they are tabs of a destination. */
function buildNav({ aiOrg, server, canSetup, inboxCount }: NavOpts): Group[] {
  // Server mode adds the personal inbox (tasks, reviews, mentions) in front of the organization's decisions.
  const inboxPages: Sub[] = [...(server ? [{ href: '/inbox', key: 'navInbox' as Key }] : []), ...(aiOrg ? [{ href: '/owner/decisions', key: (server ? 'decisions' : 'navInbox') as Key }] : [])];
  const g: Group[] = [
    { key: 'navHome', items: [
      { key: 'navHome', icon: Home, pages: aiOrg ? [{ href: '/', key: 'dashboard', exact: true }, { href: '/owner', key: 'owner', exact: true }] : one('/', 'dashboard', true) },
      ...(inboxPages.length ? [{ key: 'navInbox' as Key, icon: Inbox, pages: inboxPages, badge: inboxCount }] : []),
    ] },
    { key: 'navWork', items: [
      { key: 'sessions', icon: MessagesSquare, pages: [{ href: '/sessions', key: 'sessions' }, { href: '/timeline', key: 'timeline' }, { href: '/projects', key: 'projects' }] },
      { key: 'search', icon: Search, pages: [{ href: '/search', key: 'search' }, { href: '/ask', key: 'ask' }] },
      { key: 'navChanges', icon: FileDiff, pages: [{ href: '/changes', key: 'changes' }, { href: '/worktrees', key: 'worktrees' }, { href: '/verify', key: 'verify' }] },
      { key: 'tasks', icon: ListChecks, pages: one('/tasks', 'tasks') },
      { key: 'navContinue', icon: ArrowRightLeft, pages: one('/handoff', 'handoff') },
    ] },
    { key: 'navAgentsGroup', items: [
      { key: 'navAgents', icon: Bot, pages: [{ href: '/agents', key: 'agents' }, { href: '/import', key: 'import' }] },
      { key: 'navSkills', icon: Store, pages: one('/skills', 'skillsShop') },
      { key: 'navLibrary', icon: Library, pages: [{ href: '/prompts', key: 'prompts' }, { href: '/knowledge', key: 'knowledge' }] },
    ] },
  ];
  if (aiOrg)
    g.push({ key: 'navOrg', items: [
      { key: 'navOffice', icon: Building, pages: one('/office', 'office') },
      { key: 'navPeople', icon: Network, pages: one('/org', 'org') },
      { key: 'navOrders', icon: Send, pages: [{ href: '/owner/orders', key: 'orders' }, { href: '/schedules', key: 'schedules' }] },
      { key: 'navActivity', icon: Radio, pages: one('/activity', 'activity') },
    ] });
  g.push(
    { key: 'navInsights', items: [
      { key: 'navCosts', icon: DollarSign, pages: one('/costs', 'costs') },
      { key: 'navReports', icon: BarChart3, pages: one('/wrapped', 'wrapped') },
    ] },
    { key: 'navAdmin', items: [
      { key: 'navSettings', icon: Settings, pages: [{ href: '/settings', key: 'settings' }, { href: '/backups', key: 'backups' }, ...(aiOrg ? [] : [{ href: '/schedules', key: 'schedules' as Key }])] },
      ...(canSetup ? [{ key: 'setup' as Key, icon: Sparkles, pages: one('/setup', 'setup') }] : []),
    ] },
  );
  return g;
}

const onPage = (path: string, p: Sub) => (p.exact ? path === p.href : path === p.href || path.startsWith(`${p.href}/`));
/** Longest matching page wins, so /owner/orders is Orders and not Home's /owner. */
function findActive(nav: Group[], path: string) {
  let best: { dest: Dest; page: Sub } | null = null;
  for (const g of nav) for (const d of g.items) for (const p of d.pages) if (onPage(path, p) && (!best || p.href.length > best.page.href.length)) best = { dest: d, page: p };
  return best;
}

export function Shell({ t, lang, theme, aiOrg, demo = false, auth = null, perms = null, server = false, inboxCount = 0, companyName = '', children }: { t: Dict; lang: Lang; theme: Theme; aiOrg: boolean; demo?: boolean; auth?: ShellAuth; perms?: ShellPerms; server?: boolean; inboxCount?: number; companyName?: string; children: ReactNode }) {
  const nav = buildNav({ aiOrg, server, canSetup: !server || !!perms?.admin, inboxCount });
  const pathname = usePathname();
  const router = useRouter();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const active = findActive(nav, pathname);
  // Lock page scroll while the mobile menu is open.
  useEffect(() => {
    document.body.style.overflow = open ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [open]);
  const setCookie = (k: string, v: string) => (document.cookie = `${k}=${v}; path=/; max-age=31536000; samesite=strict`);
  const setLang = (l: Lang) => {
    setCookie('dc_lang', l);
    router.refresh();
  };
  const setTheme = (th: Theme) => {
    setCookie('dc_theme', th);
    document.documentElement.classList.remove('dark', 'light');
    document.documentElement.classList.add(th);
    router.refresh();
  };
  const signOut = async () => {
    try {
      await api('auth/signout', { method: 'POST' });
    } catch {
      /* already signed out */
    }
    router.replace('/signin');
    router.refresh();
  };
  // The sign-in page has no sidebar or navigation; it renders its own centered card.
  if (pathname === '/signin') return <div className="min-h-screen">{children}</div>;

  const brand = (
    <Link href="/" className="flex min-w-0 items-center gap-2.5">
      <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
        <Archive className="size-4" />
      </div>
      <div className="min-w-0">
        <div className="text-sm font-semibold text-foreground">DevContinuity</div>
        <div className="truncate text-xs leading-tight text-subtle" title={companyName || t.appTagline}>{companyName || t.appTagline}</div>
      </div>
    </Link>
  );

  const sidebar = (
    <nav className="flex-1 overflow-y-auto px-3 pb-4" aria-label={t.menu}>
      {nav.map((g) => (
        <div key={g.key} className="mb-3">
          <div className="px-2 pb-1 text-xs font-semibold text-subtle">{t[g.key]}</div>
          {g.items.map((d) => {
            const on = active?.dest === d;
            const Icon = d.icon;
            return (
              <Link key={d.key} href={d.pages[0].href} onClick={() => setOpen(false)} aria-current={on ? 'page' : undefined} className={cn('flex min-h-11 items-center gap-2.5 rounded-lg px-2.5 text-sm transition-colors lg:min-h-9', on ? 'bg-primary-soft font-medium text-foreground' : 'text-fg-secondary hover:bg-surface-hover hover:text-foreground')}>
                <Icon className={cn('size-4 shrink-0', on ? 'text-primary-text' : 'text-muted-foreground')} />
                <span className="min-w-0 flex-1 truncate">{t[d.key]}</span>
                {!!d.badge && <span className="rounded-full bg-warning-soft px-1.5 text-xs font-semibold tabular-nums text-warning">{d.badge}</span>}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );

  const tabs = active && active.dest.pages.length > 1 && (
    <nav aria-label={t.sectionNav} className="dc-scroll mb-5 flex gap-1 border-b border-border">
      {active.dest.pages.map((p) => {
        const on = p === active.page;
        return (
          <Link key={p.href} href={p.href} aria-current={on ? 'page' : undefined} className={cn('-mb-px inline-flex min-h-11 shrink-0 items-center whitespace-nowrap border-b-2 px-3 text-sm transition-colors', on ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}>
            {t[p.key]}
          </Link>
        );
      })}
    </nav>
  );

  // Phone tab bar: the four most used destinations plus the full menu.
  const bottom: Dest[] = [nav[0].items[0], nav[1].items[0], nav[1].items[1], aiOrg ? nav[3].items[0] : nav[2].items[0]];
  const iconBtn = 'grid size-11 shrink-0 place-items-center rounded-lg border border-border text-fg-secondary hover:bg-surface-hover lg:size-9';

  return (
    <div className="flex min-h-screen">
      <a href="#main" className="skip-link">{t.skipToContent}</a>
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-e border-border bg-sunken lg:flex">
        <div className="px-5 py-4">{brand}</div>
        {sidebar}
        {/* "Local-first" is only true for the desktop app. */}
        {!server && <div className="border-t border-border p-3 text-xs text-subtle">{t.footerNote}</div>}
      </aside>

      {/* Mobile menu */}
      {open && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label={t.menu}>
          <button className="absolute inset-0 bg-black/60 backdrop-blur-sm" aria-label={t.close} onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 start-0 flex w-72 max-w-[85vw] flex-col border-e border-border bg-sunken shadow-overlay">
            <div className="flex items-center justify-between gap-2 px-4 py-3">
              {brand}
              <button onClick={() => setOpen(false)} className={iconBtn} aria-label={t.close}>
                <X className="size-5" />
              </button>
            </div>
            {sidebar}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {demo && (
          <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 bg-warning-soft px-3 py-1.5 text-center text-xs font-medium text-warning" role="note">
            <span className="rounded bg-warning px-1.5 py-0.5 text-xs font-bold uppercase tracking-wider text-background">{t.demoBadge}</span>
            <span>{t.demoRibbon}</span>
            <code className="rounded bg-sunken px-1.5 py-0.5 font-mono" dir="ltr">npm i -g github:ahmadrashed1999/devcontinuity</code>
          </div>
        )}
        <header className="sticky top-0 z-20 flex items-center gap-2 border-b border-border bg-background/90 px-3 py-2 backdrop-blur sm:px-4 lg:px-8">
          <form
            className="relative min-w-0 max-w-xl flex-1"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              if (q.trim()) router.push(`/search?q=${encodeURIComponent(q.trim())}`);
            }}
          >
            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-subtle" />
            <input value={q} onChange={(e) => setQ(e.target.value)} type="search" placeholder={t.searchPlaceholder} aria-label={t.search} className="h-11 w-full rounded-lg border border-control bg-card ps-9 pe-3 text-sm text-foreground outline-none placeholder:text-subtle focus:border-primary lg:h-9" />
          </form>
          <NotificationBell />
          {aiOrg && (!perms || perms.org) && <KillSwitch />}
          {auth && (
            <div className="hidden min-w-0 items-center gap-2 text-xs text-muted-foreground sm:flex">
              <UserRound className="size-4 shrink-0" />
              <span className="max-w-44 truncate" title={auth.email ?? auth.label}>
                {t.signedInAs.replace('{name}', auth.name || auth.email || auth.label)}
              </span>
              {!auth.breakglass && (
                <button type="button" onClick={() => void signOut()} className={iconBtn} title={t.signOut} aria-label={t.signOut}>
                  <LogOut className="size-4" />
                </button>
              )}
            </div>
          )}
          <button onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} className={iconBtn} title={theme === 'dark' ? t.themeLight : t.themeDark} aria-label={theme === 'dark' ? t.themeLight : t.themeDark}>
            {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </button>
          <button onClick={() => setLang(lang === 'en' ? 'ar' : 'en')} className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-lg border border-border px-3 text-sm text-fg-secondary hover:bg-surface-hover lg:h-9" title={lang === 'en' ? 'العربية' : 'English'} aria-label={lang === 'en' ? 'العربية' : 'English'}>
            <Languages className="size-4" />
            <span className="hidden sm:inline">{lang === 'en' ? 'العربية' : 'English'}</span>
          </button>
        </header>
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1400px] flex-1 px-4 pt-5 pb-24 outline-none sm:pt-6 lg:px-8 lg:pb-6">
          {tabs}
          {children}
        </main>
        <nav aria-label={t.menu} className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-border bg-sunken pb-[env(safe-area-inset-bottom)] lg:hidden">
          {bottom.map((d) => {
            const on = active?.dest === d;
            const Icon = d.icon;
            return (
              <Link key={d.key} href={d.pages[0].href} aria-current={on ? 'page' : undefined} className={cn('flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs', on ? 'text-primary-text' : 'text-muted-foreground')}>
                <Icon className="size-5" />
                <span className="max-w-full truncate px-1">{t[d.key]}</span>
              </Link>
            );
          })}
          <button onClick={() => setOpen(true)} className="flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs text-muted-foreground" aria-label={t.menu}>
            <Menu className="size-5" />
            <span>{t.menu}</span>
          </button>
        </nav>
      </div>
    </div>
  );
}
