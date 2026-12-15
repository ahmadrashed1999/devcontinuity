# UX audit and proposed information architecture (Phase 2a)

**Date:** 2026-12-15 · **Build audited:** `main@0fcad76` (running instance on `localhost:3210`, real data: 452 sessions, 7 agents, AI organization on) · **Scope:** all 30 pages, English and Arabic, desktop (1280 px) and phone (375 px) = 120 page views.

**Design artifacts (private to the owner):**
- Design System: <https://claude.ai/artifact/Bv4xej6nzrpnKvv4EZKR9e>
- Key screens (Phase 2c canvas, 29 artboards on 9 pages): <https://claude.ai/artifact/8GRr6pNVHj22ZWy4WTc5e9>
- This audit as a page: <https://claude.ai/artifact/MmDNBfyPt4Yj1J8JkDYBVe>

## How this was checked

- Every page was loaded in headless Edge through `scripts/demo/cdp.mjs` (the same driver as the screenshot and RTL scripts) with the `dc_lang` cookie set to `en` and `ar`, at 1280×800 and 375×812 (mobile emulation). After 2.5 s each page ran an in-page check: headings and landmarks, interactive elements without an accessible name, inputs without a label, target sizes, horizontal overflow, WCAG text contrast of every text node against its real background, text under 12 px, and English words left on Arabic pages. Screenshots of all 120 views were reviewed for layout and naming.
- Hard-coded colours and sizes were counted with `grep` over `src/` (counts below).
- Not checked by hand: screen-reader announcements (NVDA/VoiceOver), keyboard-only walk-through of every flow, the 3D Office view (headless has no GPU), light theme (does not exist), and 200 % zoom.

## Top findings (read these first)

1. **The navigation is a list of 30 tools, not a product.** 6 sidebar groups, 31 links, several pairs that do the same job under different names (Overview vs Owner Console, Timeline vs Live Activity, Tasks vs Orders vs Office tasks, Handoff Center vs the "Continue" tab vs the "Continue with another AI agent" button, Office tabs that repeat `/org` and `/owner/decisions`). A new company user cannot tell where to start. → New IA below: 6 groups, 17 destinations.
2. **Arabic is incomplete on the organization pages.** The kill switch ("Stop all") is English on every Arabic page; the Owner Console, Organization, Activity, Backups, Schedules, Verify and parts of Agents, Search and Changes show English labels ("AI spend this month", "Working now", "Background service", "Tool calls", "Encrypted cloud backup"…). The sidebar footer and "You" in the Office are English too. The notification count `99+` renders as `+99` in RTL.
3. **Contrast fails in the core components, so it fails everywhere.** 1,732 of 17,568 text elements (9.9 %) are below WCAG AA. Three causes cover almost all of them: the primary colour `#6366f1` used as **text** on cards (3.97:1: "View all", "Details & install", "+ set model", "source session", "+ Add a worker"); **white on `#6366f1`** buttons (4.47:1: every primary button); white on the red notification badge (3.76:1). Plus `text-slate-500` labels (≈3.9:1) and 1 px department labels on the Office floor (1.52:1).
4. **Targets are too small for touch.** On the phone, 2,096 of 2,521 interactive elements (83 %) are under 44 px and 1,223 (49 %) under 24 px: links "View all" 44×16, "copy" 26×17, checkboxes 13×13, "Run now"/"Delete"/"Test" 22 px tall, Office floor seats 11 px tall. The session detail page has 396 targets under 24 px.
5. **No loading, error or not-found states.** There is no `loading.tsx`, `error.tsx` or `not-found.tsx` in `src/app`; a slow page (Costs took 12–43 s in this run) shows nothing until it is done, and a server error shows the framework page. 16 of 30 pages have no empty state (`Empty` is used in 13 files).
6. **Forms rely on placeholders.** 112 inputs and selects across the pages have no label (only a placeholder or nothing): Settings providers ("model id", "API key"), Backups cloud fields, Schedules, Import, Org chart budget fields ("none" ×18), Tasks filters (60 selects), session filter, Ask box.
7. **Every page has the same browser title** ("DevContinuity"), there is no skip link, and the Office floor plan is a `<svg>` of `role="button"` groups with no names (18 per page) and only an opacity change on focus.
8. **The design system in code is not the one in use.** `src/components/ui/` (shadcn: Button, Card, Dialog, Tabs, Table…) is imported **nowhere**; pages use `dc/ui.tsx` helpers plus 186 raw `<button>`, 29 raw `<select>` and 14 `window.confirm()` dialogs, each styled inline. 733 hard-coded palette classes, 176 hex colours and 181 arbitrary sizes bypass the tokens; 152 places use 10–11 px text.
9. **Dense pages show every tool at once.** Session detail stacks three toolbars (Continue / Summarize / Export ×3, then "Open in" ×6, then tabs, then 6 filter chips); the Office has two toolbars (9 buttons) plus 6 tabs above the floor; Settings has 7 tabs mixing personal and organization settings. Phone header crowds menu, search, bell, Stop all and language into 375 px, leaving a 100 px search box ("Search…" truncated, Arabic "ابحث ف").
10. **Department colours collide and can be red.** `departmentColor()` hashes the key into 18 colours, so departments share colours and some (Web engineering, Security) get red, which also means danger.

What works well and should stay: no page scrolls sideways at 375 px in either language (the existing `rtl-check` pays off), every page has one `h1` and a `<main>`, logical properties are used almost everywhere (30 physical classes left), the global `:focus-visible` outline exists, agent identity colours are consistent, and pages load fast (most under 3 s including a 2.5 s settle wait).

## 1. Navigation and information architecture

### Today

| Group (EN / AR) | Items |
| --- | --- |
| Overview / نظرة عامة | Overview, Connected agents, Skills Shop, Search, AI Coding Wrapped |
| History / السجل | Projects, Sessions, Timeline, Tasks, Ask my projects |
| Code / الكود | Code Changes, Worktrees, Verify & Triage |
| Continue work / متابعة العمل | Handoff Center, Prompt Library, Knowledge Base |
| Data & settings / البيانات والإعدادات | Import Center, Costs & Limits, Schedules, Backups, Settings |
| AI Organization / فريق الذكاء الاصطناعي | Office, Owner Console, Decision Inbox, Review Queue, Orders, Organization, Live Activity |

Plus the header: global search, "Continue with another AI agent", notifications, kill switch, language. Plus Office's own tabs: Floor, Org chart, Rules, Library, Team chat, Waiting.

### Problems

- **Duplicates and near-duplicates**
  - *Overview* (`/`) and *Owner Console* (`/owner`) are both "home"; the brand link goes to `/owner` when the organization is on, `/` otherwise.
  - *Timeline* (sessions by time) and *Live Activity* (organization events) are both activity feeds; *Sessions* is the same data as Timeline in a table.
  - *Decision Inbox* and *Review Queue* are two inboxes for one person; Office "Waiting" repeats the Decision Inbox; Office "Org chart" repeats `/org`.
  - *Tasks* (tasks extracted from transcripts), *Orders* (owner → CEO) and Office employee *Tasks* are three different things all called tasks in some place.
  - *Handoff Center*, the session "Continue" tab and the header "Continue with another AI agent" button all start the same handoff.
  - *Import Center* and "Import sessions" on Connected agents overlap; *Code Changes* and *Worktrees* are two views of git state.
  - *Verify & Triage* and the "Needs checking" filter on Tasks show the same claims.
  - *Costs & Limits* and Settings › "AI providers, routes & budget" and Settings › "Organization limits" all set spending limits.
  - *Prompt Library* and *Knowledge Base* are both "saved text for agents"; *Schedules* creates recurring orders.
- **Unclear names**: "Wrapped" (a year-in-review metaphor most users will not know), "Owner Console" (wrong once there are many humans), "Worktrees" (git jargon on a first screen), "Verify & Triage", "Ask my projects", "Handoff Center"; group "Overview" contains an item also called "Overview".
- **EN/AR mismatch**: "Organization" is الهيكل التنظيمي (org chart) in Arabic while the page is the whole AI team setup; "AI Organization" is فريق الذكاء الاصطناعي (AI team); "Schedules" is المهام المجدولة (scheduled tasks), which collides with "Tasks".
- **Agents means two things**: "Connected agents" (coding tools on this PC) vs AI employees in the Office (roles). In the company edition people will also be roles.
- **Two levels of tabs** inside pages (Settings 7, Office 6, session detail 5 + filter chips) hide whole features one click deeper than the sidebar suggests.

### Proposed information architecture

Six groups, 17 sidebar destinations (from 31). Everything else becomes a tab, a filter or a panel inside one of them. Old URLs keep working with redirects (2d, step 4).

| Group | Destination (EN / AR) | Contains (today's pages) |
| --- | --- | --- |
| **Home** | Home / الرئيسية | `/` Overview + `/owner` Owner Console + Wrapped (as a "Your year" card). Two variants: individual and manager (see screens). |
| | Inbox / الوارد | `/owner/decisions` + `/owner/reviews` + Office "Waiting" + tasks assigned to me + mentions. Badge = items waiting. |
| **Work** | Sessions / الجلسات | `/sessions` + `/timeline` (a "By time" view toggle) + `/projects` (a "By project" grouping; project detail stays at `/projects/[id]`) |
| | Search / البحث | `/search` + `/ask` (an "Ask" mode in the same box) |
| | Changes / التغييرات | `/changes` + `/worktrees` (tab) + `/verify` (tab "Claims to check") |
| | Tasks / المهام | `/tasks` (transcript tasks) + organization work items, one list with a "Source" filter |
| | Continue / المتابعة | `/handoff`; the header button and session tab link here |
| **Agents** | Agents / الوكلاء | `/agents` + `/import` (tab "Import") + per-company allowed agents (admin) |
| | Skills / المهارات | `/skills` |
| | Library / المكتبة | `/prompts` + `/knowledge` (two tabs) + Office "Library" |
| **Organization** | Office / المكتب | `/office` (floor, 3D, team chat, meeting room). Office tabs reduce to Floor · Team chat; its "Org chart", "Rules", "Waiting" tabs link to the pages below. |
| | People & roles / الأشخاص والأدوار | `/org` (org chart, role editor, role catalog "Hire") + Office "Rules" |
| | Orders / الطلبات | `/owner/orders` + `/schedules` (recurring orders) |
| | Activity / النشاط | `/activity` (organization feed; filters for person/agent/department) |
| **Insights** | Costs / التكاليف | `/costs` + budgets per department (read view) |
| | Reports / التقارير | `/wrapped` and later per-department dashboards |
| **Admin** | Settings / الإعدادات | `/settings` split into: Company, People & permissions, Departments & budgets, AI providers, Agents policy, Data & privacy (incl. `/backups`), Security, Audit log. Personal preferences (language, theme, phone access) move to a user menu. |

Rules for the new navigation:
- The **header** keeps only: menu (phone), global search, Inbox bell, kill switch (managers and admins only, as an icon button with a label), user menu (language, theme, sign out). "Continue with another AI agent" moves into Sessions and Home.
- **Personal mode** hides Organization and Admin › People; **server mode** shows groups by access level (Viewer sees Home, Work, Insights).
- Never more than 6 items per group and no item named like its group.

## 2. Page-by-page notes

Counts are from the automated check (EN desktop unless noted). "Small targets" = under 24 px; on the phone, the 44 px rule fails on nearly every page.

| Page | Main issues |
| --- | --- |
| `/` Overview | Two primary CTAs; stat values in decorative colours (cyan, indigo) with no meaning; "View all" links 16 px tall and 3.97:1; 59 small targets. |
| `/agents` | 5 unlabeled "custom path (optional)" inputs; white on indigo 4.47:1 (×11); "copy" links 26×17; Arabic: 8+ English strings ("Import sessions", "Live connections"…). |
| `/skills` | 106 "Details & install" links at 3.97:1; 335 text nodes under 12 px; Arabic: category names English ("Code subagents", "Your own"). |
| `/search` | Result tabs English in Arabic ("User messages", "Tool calls", "Tool output"); result titles are 20 px tall targets. |
| `/wrapped` | Name unclear; good standalone share page; fold into Reports and a Home card. |
| `/projects`, `/projects/[id]` | 262 tiny text nodes; "Open session", "Knowledge base" 16 px targets at 3.97:1. |
| `/sessions` | 93 small targets (agent and project chips 17 px tall); 298 tiny text nodes; no filters visible on phone. |
| `/sessions/[id]` | The most-used page and the densest: three action rows, 6 "Open in" buttons, export ×3, 6 filter chips; 396 small targets; 95 contrast failures ("more" links 4.29:1); unlabeled filter input; transcript uses a coloured start border for the role. |
| `/timeline` | 209 small targets; duplicates Sessions. |
| `/tasks` | 60 unlabeled selects; 62 contrast failures ("source session" 11 px at 3.97:1); 635 tiny text nodes; status tabs 23 px tall. |
| `/ask` | Unlabeled question box and selects; disabled "Send" has no name when empty. |
| `/changes`, `/worktrees` | Fine visually; Arabic strings missing ("Uncommitted changes", "Files changed"); "Git details" 16 px link. |
| `/verify` | 91 small targets ("→ completed" 16 px); English in Arabic ("Likely done", "Nothing changes until you approve"). |
| `/handoff` | Download links ("ZIP") at 3.97:1; Arabic partly English. |
| `/prompts`, `/knowledge` | Template select overflows its card at 375 px (EN and AR); 159 small targets on Knowledge; filters are 22 px chips. |
| `/import` | 5 unlabeled fields incl. file input; select overflows at 375 px. |
| `/costs` | Slowest page (12.8 s desktop, 43.6 s phone in Arabic) with no loading state; "Code can…" and "Please upgrade your plan" English in Arabic. |
| `/schedules` | 6 unlabeled fields; "Run now" / "Delete" 22 px; Delete uses `confirm()`; all schedule names English in Arabic. |
| `/backups` | 5 unlabeled cloud fields (Account ID, Bucket, keys); 13×13 checkbox; English in Arabic ("Encrypted cloud backup", "Keep the passphrase safe"). |
| `/settings` | 7 tabs mixing personal and company settings; 100 small targets; unlabeled provider fields; "+ set model" 3.97:1. |
| `/office` | 18 nameless `role="button"` seats, focus is opacity only; 1 px department labels at 1.52:1 on a beige floor; two toolbars + 6 tabs; tabs repeat other pages; "You" and "Stop all" English in Arabic; department colours include red. 3D view not checked. |
| `/owner` | Repeats Overview; Arabic heavily untranslated (stat labels, "Kill switch: stop all agents", "Two agents side by side", "Order", "Send"); textarea label is a placeholder. |
| `/owner/decisions`, `/owner/reviews` | Fine but two inboxes; empty states good ("Nothing important happens until you answer"), Arabic subtitle English. |
| `/owner/orders` | Same composer as Owner Console; unlabeled. |
| `/org` | 18 unlabeled budget inputs (placeholder "none", 24 px tall); "+ Add a worker" links 3.97:1; Arabic subtitle English. |
| `/activity` | Fine layout; English in Arabic ("What every…", "Running now", "Background service"). |

All pages: same `<title>`; no skip link; sidebar footer "Local-first · originals never modified" is English and 10 px at 3.9:1; notification badge `99+` white on red 3.76:1 and shown as `+99` in RTL; tagline truncated in the sidebar.

## 3. Components and consistency

- `src/components/ui/*` (13 shadcn components) are **dead code**: 0 imports outside the folder. The real kit is `src/components/dc/ui.tsx` (`PageHeader`, `Panel`, `Stat`, `Pill`, `StatusPill`, `AgentBadge`, `Empty`, `LinkButton`, `KV`, `Tabs`, `Pager`).
- **Buttons**: 186 raw `<button>` with hand-written classes in at least 6 heights (h-6, h-7, h-8, h-9, py-1, py-2) and 4 shapes; only `LinkButton` is shared.
- **Selects**: 29 native `<select>` with three different stylings; no combobox for long lists (models, projects).
- **Dialogs**: 14 `window.confirm()` calls; no shared dialog, sheet or toast. Success and failure of actions are mostly silent or inline text.
- **Tabs**: three implementations (`dc/ui.tsx` link tabs, Office tabs, Settings tabs).
- **Status**: `STATUS_STYLE`, `END_STATE_STYLE`, `VERIFY_STYLE`, `AGENT_COLORS` in `format.ts` hard-code palette classes; `VerifyTag` text is English-only (`'AI-reported'`, `'evidence found'`).
- Missing components the company edition needs: avatar (person vs agent), presence, approval card, chat message, task card, file list, combobox, menu, toast, tooltip, sheet. All are specified in the Design System.

## 4. Empty, loading and error states

- No route has `loading.tsx`, `error.tsx` or `not-found.tsx`. Server pages render only when all data is ready; client panels show nothing or "…" while fetching.
- Good empty states exist on Decisions, Reviews and some panels (`Empty`), but 16 pages have none: a new user with no data sees blank cards (Overview stat tiles, Activity, Office without departments, Costs without providers).
- Errors from AI providers and jobs appear as raw messages in small text; there is no retry pattern.
- Proposal: every route gets a skeleton `loading.tsx` and an `error.tsx` (plain cause + Retry + link to Settings when it is a configuration problem); every list gets an `EmptyState` with one action. A first-run setup wizard replaces "empty everything" for new companies.

## 5. Accessibility (WCAG 2.1 AA)

| Criterion | Status | Evidence |
| --- | --- | --- |
| 1.4.3 Contrast (text) | **Fail** | 1,732 / 17,568 text elements; primary-as-text 3.97:1, white on primary 4.47:1, white on red 3.76:1, slate-500 ≈3.9:1, Office floor labels 1.52:1 |
| 1.4.11 Non-text contrast | **Fail** | Input borders `rgb(148 163 184 / .14–.2)` ≈1.3:1 against the card; checkboxes 13 px |
| 2.4.1 Bypass blocks | **Fail** | No skip link; 31 sidebar links before content |
| 2.4.2 Page titled | **Fail** | All 30 pages titled "DevContinuity" |
| 2.4.7 Focus visible | Partial | Global `:focus-visible` outline exists; 10 `outline-none` overrides, Office seats show only opacity |
| 4.1.2 Name, role, value | **Fail** | 18 nameless Office seats; unlabeled inputs and selects (112); disabled icon buttons without names |
| 3.3.2 Labels or instructions | **Fail** | Placeholder-only fields on Settings, Backups, Schedules, Import, Org, Tasks, Ask |
| 2.5.5 Target size (AAA, required by the brief for touch) | **Fail** | 83 % of phone targets under 44 px; 49 % under 24 px |
| 1.4.4 / 1.4.12 Resize, text spacing | Risk | 152 uses of 10–11 px text; not tested at 200 % |
| 1.3.1 Info and relationships | Partial | Good: one `h1`, `<main>`, `<nav aria-label>`; tables used for tabular data |
| 2.3.3 / motion | Partial | `live-pulse` and 3D camera ignore `prefers-reduced-motion` |
| 3.1.2 Language of parts | **Fail** | English strings inside Arabic pages are not marked `lang="en"` (they should be translated instead) |

## 6. RTL and Arabic

- **No horizontal overflow** at 375 px or 1280 px on any page in Arabic. Good.
- **Untranslated strings** (examples; "Stop all" is on every Arabic page and 26 of 30 show more English text, mostly UI labels, some of it user data such as session titles): "Stop all", "You", "Local-first · originals never modified", "AI spend this month", "Working now", "Background service", "Unverified agent claims", "Kill switch: stop all agents", "Two agents side by side", "Order", "Send", "No specific project / detect", "Import sessions", "Live connections", "User messages", "Tool calls", "Tool output", "Uncommitted changes", "Files changed", "Likely done", "Encrypted cloud backup", "Keep the passphrase safe", "Daily owner brief", "Code subagents", "Your own", "AI-reported", "evidence found". Root cause: strings hard-coded in components (`VerifyTag`, `KillSwitch`, panels in `tools-ui.tsx`, `panels.tsx`, `live-ui.tsx`, `ui.tsx` of the org module) instead of `i18n.ts`.
- **Bidi**: `99+` shows as `+99`; Latin paths and model ids are mostly isolated with `dir="ltr"`, but session titles mixing Arabic and code are not wrapped in `<bdi>`.
- **Physical properties**: 30 left (`office-ui.tsx` 9, `ui/button.tsx` 8, tabs/table/dialog/badge in `ui/`).
- **Type**: Tajawal is used at Inter sizes, so Arabic UI text looks one size smaller; 10–11 px Arabic is hard to read.
- **Icons**: the "Continue" arrow and handoff arrows mirror correctly in most places; the sidebar footer and the header layout mirror correctly.

## 7. Hard-coded colours and sizes

Totals over `src/` (`.tsx`/`.ts`): **733** Tailwind palette colour classes (533 of them `slate`/`gray`/`black`/`white`), **176** hex colours, **181** arbitrary sizes (`[NNpx]`/`[NNrem]`), **152** text sizes of 10–11 px.

| File | Palette classes | Hex | Arbitrary sizes |
| --- | ---: | ---: | ---: |
| `src/modules/org/office-ui.tsx` | 119 | 40 | 48 |
| `src/components/dc/tools-ui.tsx` | 73 | 0 | 15 |
| `src/modules/org/ui.tsx` | 52 | 0 | 12 |
| `src/components/dc/skills-shop.tsx` | 43 | 2 | 14 |
| `src/lib/format.ts` | 35 | 17 | 0 |
| `src/components/dc/panels.tsx` | 31 | 0 | 5 |
| `src/components/dc/common.tsx` | 26 | 0 | 3 |
| `src/components/dc/settings-ui.tsx` | 24 | 0 | 3 |
| `src/components/dc/review.tsx` | 24 | 0 | 2 |
| `src/components/dc/shell.tsx` | 23 | 2 | 5 |
| `src/components/dc/live-ui.tsx` | 19 | 0 | 2 |
| `src/app/wrapped/page.tsx` | 19 | 0 | 3 |
| `src/components/dc/session-timeline.tsx` | 18 | 0 | 5 |
| `src/components/dc/limit-handoff.tsx` | 18 | 0 | 3 |
| `src/components/dc/import-center.tsx` | 18 | 0 | 4 |
| `src/app/projects/[id]/page.tsx` | 18 | 0 | 5 |
| `src/components/dc/continue-panel.tsx` | 16 | 0 | — |
| `src/app/(org)/owner/orders/page.tsx` | 15 | 0 | — |
| `src/components/dc/ui.tsx` | 14 | 0 | 3 |
| `src/app/costs/page.tsx` | 14 | 0 | 4 |
| `src/modules/org/office-layout.ts` | — | 37 | — |
| `src/modules/org/office-scene.tsx` | — | 34 | 3 |
| `src/modules/org/office-character.tsx` | — | 30 | 3 |
| `src/components/dc/wrapped-share.tsx` | — | 11 | — |
| 21 other files | 118 | 3 | 39 |

The Office scene and character hex values (skin, hair, furniture, floor) are illustration colours and can stay as a separate palette; everything else maps to tokens. Commands to recount:

```bash
grep -rEo '\b(text|bg|border|from|to|via|ring|fill|stroke|outline|shadow|divide|placeholder)-(slate|gray|zinc|neutral|stone|black|white|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)(-[0-9]+)?(/[0-9]+)?\b' src --include=*.tsx --include=*.ts | cut -d: -f1 | sort | uniq -c | sort -nr
grep -rEo '\[[0-9.]+(px|rem)\]' src --include=*.tsx | cut -d: -f1 | sort | uniq -c | sort -nr
```

## 8. Recommendations for 2d (in order)

1. Tokens from the Design System into `globals.css` with a light theme and theme switch; fix `primary` (`#5b5ff0` dark / `#4f46e5` light), add `primary-text` for links, `text-subtle` as the floor, `border-control` for inputs.
2. Rebuild `src/components/ui/` on `@base-ui/react` to the Design System and move every page to it (Button, IconButton, Input + Label, Select, Combobox, Dialog/Sheet replacing `confirm()`, Toast, Menu, Tabs, Badge, EmptyState, Skeleton). Delete the unused shadcn variants.
3. New sidebar and header per the IA, with redirects; per-page `<title>`; skip link; user menu.
4. `loading.tsx` / `error.tsx` / `not-found.tsx` for every route group; EmptyState on every list.
5. Move every hard-coded string to `i18n.ts`; add a test that fails when an Arabic page renders English UI strings (extend `scripts/demo/rtl-check.mjs`).
6. Touch targets: 44 px controls below 1024 px; checkboxes 18 px with a 24 px row.
7. Office: keyboard list of seats with names; department colours by order (8 accents, no red); readable floor labels; fewer toolbars.
8. Lint/test: fail on new `slate-*`/`gray-*`/`black`/`white` classes and `[NNpx]` sizes outside the token file.

## 9. Screens designed in 2c

Sign-in + setup wizard · Home (individual, manager) · Inbox · Virtual Office (2D, 3D, employee panel, chat, meeting room) · Org chart · Role editor + catalog · Agents admin · Sessions list + detail · Admin (people, departments & budgets, providers, audit log, privacy). Each has desktop and phone versions, with English plus Arabic variants (Home desktop and phone, Inbox phone) and dark plus light versions spread across the screens. Every artboard has a dark/light switch under Tweaks. Canvas: <https://claude.ai/artifact/8GRr6pNVHj22ZWy4WTc5e9>

## 10. Phase 2d status (first pass, all screens)

Done in code, on every page through the shared shell, tokens and a class sweep:
- Design-system tokens in `src/app/globals.css` with a **light theme** (sun/moon button in the header, `dc_theme` cookie). Pastel 100–300 text shades switch to their readable 700–800 step in light.
- Sidebar rebuilt to the new IA (6 groups, 17 destinations with the organization on, 12 without). Pages that merge into one destination show **section tabs** (Sessions · Timeline · Projects, Search · Ask, Changes · Worktrees · Verify, …). Old URLs are unchanged, so no redirects were needed yet.
- Phone: bottom tab bar (Home, Sessions, Search, Office or Agents, Menu), 44 px header controls, 44 px minimum for buttons, selects and inputs on touch screens.
- 678 hard-coded classes swapped for tokens (`text-white`/`text-slate-*` → `text-foreground`/`text-fg-secondary`/`text-muted-foreground`/`text-subtle`, primary-as-text → `text-primary-text`, 10–11 px text → 12 px, dark fills → `bg-sunken`); primary-to-cyan gradients → solid primary.
- `loading.tsx`, `error.tsx`, `not-found.tsx`; a skip link; a localized browser title on every page; kill switch and notifications translated (and `99+` kept left-to-right); 34 placeholder-only inputs and the task status selects got accessible names; 8 fixed department colours, no red.

Measured on the demo workspace (23 pages × EN dark, EN light, AR phone dark, EN phone light): text below AA contrast went from 9.9 % to 2 elements of ~18,000; no page scrolls sideways; typecheck and the 111 unit tests pass.

Not done yet (needs page-level work, next pass): merging page contents (one Inbox list, Settings split, Office tabs reduced), small inline links on phones (“View all”, project names), remaining unlabeled selects inside dialogs, a user menu for language/theme/sign out, and a screen-reader pass.

### Second pass: merged pages

- **Inbox** (`/owner/decisions`) is one list of everything waiting for the owner, with filter chips *Waiting for you · Finished work to review · History*; review items show their work. `/owner/reviews` redirects to the review filter. Translated (EN/AR).
- **Settings** tabs are grouped: *You* (General, Agents, Phone access) and *Workspace* (AI providers, Features, Organization, Security); the page opens on General. Backups stays a section tab of Settings.
- **Office** tabs reduced to Office · Rules · Library · Team chat. Org chart and "Waiting for you" are now links to People & roles and the Inbox instead of copies.
- Already merged through section tabs in the first pass: Home (Overview + Owner console), Sessions (+ Timeline, Projects), Search (+ Ask), Changes (+ Worktrees, Verify), Agents (+ Import), Library (Prompts + Knowledge), Orders (+ Schedules).

Still separate pages behind those tabs (merging their contents into one view each is optional and was not done): Timeline vs Sessions, Prompts vs Knowledge, Changes vs Worktrees.
