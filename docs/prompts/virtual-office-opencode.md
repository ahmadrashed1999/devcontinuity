# Prompt for OpenCode — "Virtual Office" section

Paste everything below the line into OpenCode. Run it **one phase at a time**: OpenCode stops after
each phase, you send the result to the supervisor for testing, then say "continue with phase N".

---

You are working in the DevContinuity repo (Next.js 16.4.6, React 19.3, Prisma 6 + SQLite, Tailwind 4,
vitest). Read `AGENTS.md` first: this Next.js has breaking changes, so read the relevant guide in
`node_modules/next/dist/docs/` before writing pages, layouts or dynamic imports.

## Goal

Add a new section **Virtual Office** (`/office`): an interactive office (2D top-down by default,
switchable to 3D) where every desk is an AI employee with a role, rules, private files, tasks and chat,
plus a shared meeting room that splits an idea into sub-tasks for the right employees, and a
"Waiting for you" area where the owner approves or edits outputs before anything is executed.

## Build on what already exists — do NOT rebuild it

The repo already has an optional **AI organization module** (`src/modules/org/`, read its `README.md`):

| Need | Already there — reuse it |
| --- | --- |
| Employees, roles, system prompts | Prisma `Department` + `Role` (`instructions` = system prompt, `autonomy`, `modelRoute`, `executor`). Default chart in `src/modules/org/server/seed.ts` (`DEFAULT_ORG`, `seedOrg()` only adds missing keys). |
| Split an idea into sub-tasks per role | `createOrder()` → `planOrder()` in `src/modules/org/server/engine.ts` (CEO plans with `structured()`, creates a `plan_approval` `DecisionRequest`, then `WorkItem`s per `roleKey`, run by `tick()`). |
| Human-in-the-loop approvals | `DecisionRequest` + `answerDecision()`, UI `DecisionCard` in `src/modules/org/ui.tsx`, pages `/owner/decisions`, `/owner/reviews`. |
| Calling Claude / other providers | `chat()` and `structured()` in `src/server/ai/gateway.ts`. Keys are managed in Settings → Providers (`ProvidersSettings`) or the `ANTHROPIC_API_KEY` env var. **Never** read keys or call the Anthropic SDK directly. |
| API routing + feature gate | `orgRoutes` in `src/modules/org/api.ts` (same `[method, path, handler]` style). The router 404s them when the module is off. Pages under `src/app/(org)/` are 404 when off (`layout.tsx`). |
| Nav, i18n, UI kit | `ORG_NAV` in `src/components/dc/Shell.tsx`; `src/lib/i18n.ts` (EN + AR, RTL); `src/components/ui/*`, `PageHeader`, `Md`. |
| Paths / file safety | `dataPath()` / `ensureDir()` in `src/server/config.ts`; `safeFileName`, `isInside` in `src/server/security/paths.ts`. |

Rules:
- Keep the module boundary: nothing under `src/server/` may import the office code.
- No new dependencies except `three`, `@react-three/fiber` (v9, React 19) and `@react-three/drei`,
  pinned to exact versions. The 3D view is loaded with a client-only dynamic import so it never runs on
  the server and is not downloaded until the user switches to 3D.
- Every user-facing string goes through i18n in **English and Arabic**; layout must work in RTL.
- Do not change existing behaviour of `/owner`, `/org`, `/activity`. Do not commit; leave changes in the
  working tree.
- After every phase run: `npm run typecheck`, `npm run lint`, `npm test`, and report the output.

## Phase 1 — Office team + data

1. In `seed.ts` add a department `office` ("Virtual Office" / "المكتب الافتراضي") with these roles,
   all `executor: 'api'`, document work only, each with a clear focused `instructions` system prompt
   that states its job, what it may and may not do, and that anything external (sending, publishing,
   paying, posting ads) is an owner decision:
   - `office_manager` — Office Manager / مديرة المكتب (level `head`, reportsTo `ceo`)
   - `accountant` — Accountant / محاسب
   - `lead_gen` — Lead Generation / مسؤول جلب العملاء
   - `content_writer` — Content Writer / كاتب محتوى
   - `designer` — Designer / مصمم (writes design briefs/specs, not images)
   - `video_editor` — Video Editor / مونتير فيديو (writes scripts, shot lists, edit plans)
   - `ads_manager` — Ads Manager / مسؤول إعلانات
   - `file_organizer` — File Organizer / منظم ملفات
   Workers report to `office_manager`.
2. Prisma migration (new folder under `prisma/migrations/`, same style as the existing ones): add
   `roleKey String?` to `ChatThread` with an index, so a thread belongs to one employee
   (`roleKey = 'team'` for team chat, `'meeting'` for the meeting room). No other schema changes.
3. Add `'office'` to `DataSubdir` in `src/server/config.ts`. Employee files live in
   `dataPath('office', roleKey)`.

Stop and report.

## Phase 2 — Office API (`src/modules/org/office-api.ts`)

Export `officeRoutes` in the same tuple format and spread it into `orgRoutes` so it is gated for free.

- `GET office` → office-department roles + per-role open work-item counts + pending decision count.
- `GET office/:roleKey` → role (title, instructions, autonomy), its files, its open/recent
  `WorkItem`s (title, status, result preview), its chat thread messages.
- `GET office/:roleKey/files`, `POST office/:roleKey/files` (text upload: name + content, max 1 MB,
  `.md .txt .csv .json` only), `DELETE office/:roleKey/files/:name`. Validate `roleKey` exists, use
  `safeFileName` and `isInside` against the role folder — no path traversal.
- `POST office/:roleKey/chat` `{ message }` → appends to that role's thread, calls gateway `chat()`
  (job `chat`, the role's `modelRoute`) with system = role instructions + the role's files as context
  (cap total context at ~40 KB, say which files were cut). Returns the reply. Record cost the same way
  other gateway calls do (pass a `CallContext` with `origin: 'org'`, `roleId`, `departmentId`).
- `POST office/:roleKey/delegate` `{ idea }` → `createOrder({ instruction })` with the instruction
  prefixed "Requested via <role title>", then `planOrder()`; returns the order id. This is how a single
  employee hands an idea to the team.
- `POST office/meeting` `{ idea, lang }` → same as delegate but from the meeting room; also store the
  idea in the `'meeting'` thread.
- `GET office/team-chat`, `POST office/team-chat` `{ message }` → thread `'team'`, answered by
  `office_manager`, who may say which colleague should handle what.

Add a vitest file covering: unknown roleKey rejected, `../` file names rejected, disallowed extension
rejected, context cap applied. Stop and report.

## Phase 3 — 2D office page

- `src/app/(org)/office/page.tsx` (follow the other `(org)` pages: `dynamic`, server data loading) and
  an `OFFICE_NAV` entry (`/office`, icon `Building`) as the first item of `ORG_NAV`, i18n key `office`.
- One shared layout file `src/modules/org/office-layout.ts`: desks `{ roleKey, x, y, rot }` and the
  meeting room rectangle, in floor units. Both 2D and 3D read it. Test: every office role has a desk.
- **Top bar** (tabs): Office (floor) · Org chart (tree from `reportsToKey`) · Rules (edit each role's
  `instructions` via existing `PATCH roles/:id`) · Library (all role files + `done` work-item results,
  rendered with `Md`) · Team chat · **Waiting for you** (badge = pending decisions; renders the existing
  `DecisionCard` list, with approve / revise-with-comment / reject).
- **2D floor**: SVG top-down plan. Each desk shows name, role, and a status dot (idle / working /
  waiting for owner) from the API. Meeting room is a clickable room. Keyboard focusable, `aria-label`s.
- **Side panel** (use `Dialog` or a right-side sheet; flips side in RTL) on desk click: tabs
  Role & permissions · Files (upload/delete) · Tasks (with status) · Chat (history + input + "Send to
  team as task" button → `delegate`). Meeting room panel: idea box → `office/meeting`, then shows the
  order's plan and, after approval, each sub-task grouped by employee with its output (poll the order
  every few seconds while it is in progress; stop polling when done/failed).
- Empty state: if the office department is missing, show a button that calls `POST org/seed`.

Stop and report.

## Phase 4 — 3D view

- Toggle "2D / 3D" in the floor toolbar, remembered in `localStorage` (wrapped in try/catch).
- `OfficeScene.tsx` loaded with a client-only dynamic import; React Three Fiber + drei: floor, simple
  box desks + chairs + a low-poly person per desk (primitives only, no downloaded models), name labels
  (`Html` or `Text`), meeting room table, `OrbitControls` with limits. Click a desk → same side panel.
  Same status colours as 2D.
- Falls back to 2D with a notice if WebGL is unavailable.

Stop and report.

## Phase 5 — Docs

- Short section in `src/modules/org/README.md` and `docs/USAGE.md`: how to run (`npm run dev`, open
  `http://localhost:3210/office`), enable the module (Settings → Features → AI organization), add the
  Claude API key (Settings → Providers, or `ANTHROPIC_API_KEY` in `.env`), seed the team, and the flow
  idea → plan approval → sub-tasks → review in "Waiting for you".
- Add a CHANGELOG "Unreleased" entry.

Final report: list of changed files, test/lint/typecheck output, and anything you skipped.
