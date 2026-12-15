# AI organization module (optional, experimental)

A CEO, departments and workers that plan and carry out owner orders in sandboxed Git worktrees, with
every merge, push, PR, deployment and client message waiting for the owner's approval.

It is **off by default** and kept apart from the core (capturing, searching and continuing every
agent's work), so the core can be read without it.

| Part | Where |
| --- | --- |
| Engine, executors, agent loop, default org chart | `src/modules/org/server/` |
| API routes (`/api/org`, `/api/orders`, `/api/decisions`, `/api/killswitch`, `/api/activity`, …) | `src/modules/org/api.ts` |
| UI components | `src/modules/org/ui.tsx` |
| Pages `/owner`, `/owner/decisions`, `/owner/reviews`, `/owner/orders`, `/org`, `/activity` | `src/app/(org)/` |

## The Virtual Office (`/office`)

An interactive office where every desk is an employee, backed by the roles of the `office`
department. Employees produce **documents only**; sending, publishing, paying, posting ads and
signing up for anything stay the owner's decisions (their instructions say so, and the API has no
such action).

| Part | Where |
| --- | --- |
| 2D/3D floor data (one source for both views) | `src/modules/org/office-layout.ts` |
| API, file safety, 40 KB context cap, delegation | `src/modules/org/office-api.ts` (`officeRoutes`, spread into `orgRoutes`) |
| 2D floor, side panel, org chart, rules, library, team chat, waiting area | `src/modules/org/office-ui.tsx` |
| 3D scene (client-only, loaded on demand) | `src/modules/org/office-scene.tsx` |
| Page (feature-gated by `(org)/layout.tsx`) | `src/app/(org)/office/page.tsx` |
| Role catalog and organization templates | `src/modules/org/server/templates.ts` |
| YAML configuration (export, schema, diff, apply) | `src/modules/org/server/config-file.ts` |
| Company policies (allowed agents, autonomy, budgets, department kill switches) | `src/modules/org/server/policies.ts` |
| Setup page and wizard/configuration UI | `src/app/setup/page.tsx`, `src/components/dc/setup-wizard.tsx`, `easy-config` components |

- **Employees:** `office_manager` (head) plus accountant, lead generation, content, design, video,
  ads and file organization, seeded in `server/seed.ts`. Role keys are unique across the whole
  organization, so the office content writer is `office_content_writer` (Marketing already owns
  `content_writer`).
- **Files:** `data/office/<roleKey>/`, text only (`.md`, `.txt`, `.csv`, `.json`), 1 MB each. Names
  are validated (no paths, `..`, separators or dotfiles) and every resolved path must stay inside
  the role folder.
- **Threads:** one `ChatThread` per employee (`roleKey` = role key), plus `team` and `meeting`.
  Messages store `authorUserId` in server mode; people filling human seats reply as the human side.
- **Human seats:** a role has `kind` (`agent` | `human`) and, for people, `userId`. The engine puts
  a human task or human review into `waiting_human` and notifies `/inbox`; the person submits,
  approves or requests changes from `/inbox` (`POST /api/inbox/tasks/:id/result`) and the chain
  continues to QA, security and owner review. Presence uses `User.lastSeenAt`.
- **API:** `GET office`, `GET office/:roleKey`, `GET/POST office/:roleKey/files`,
  `DELETE office/:roleKey/files/:name`, `POST office/:roleKey/chat`,
  `POST office/:roleKey/delegate`, `GET/POST office/team-chat`, `POST office/meeting`.
  Model calls go through `chat()` with the employee's instructions, the role's files (capped at
  ~40 KB, cut files reported) and a `CallContext` of `origin: 'org'`.
- **Scale:** the UI shows one floor per department with a selector and search, starting on 2D above
  the configurable seat threshold (`officeTwoDThreshold` / `DEVCONTINUITY_OFFICE_2D_THRESHOLD`).
  Notifications (Slack, Teams, email) are queued in `OutboundNotification` and delivered by the
  worker with retries; webhook URLs live encrypted in the vault.
- **Easy configuration (Phase 6):** `/setup` hosts the wizard, templates, role catalog, YAML
  configuration editor and company policies. `POST /api/people/import` imports CSV people into
  accounts, memberships and human seats. YAML imports are validated with `zod`, previewed as a
  field-level diff and applied only with the preview hash; missing entities are kept, custom
  agents are exact. Policies (allowed executors, autonomy limit, per-department kill switches)
  are enforced in the API, templates/catalog/YAML and the engine; department kill switches pause
  queued work and stop running/local and isolated tasks for that department.
- **Idea to delivery:** meeting room or delegate → `createOrder` + `planOrder` → the CEO's plan is
  a `plan_approval` decision → after approval the engine creates one work item per role → outputs
  wait in **Waiting for you**. Nothing merges or is sent without the owner.
- **3D:** React Three Fiber + drei, primitives only, `dynamic(..., { ssr: false })`, so it never
  runs on the server and its chunk (three.js) is only fetched when the owner switches to 3D. The
  choice is remembered in `localStorage`; without WebGL the page shows the 2D floor with a notice.

## The boundary

- Nothing under `src/server/` imports the module. `src/server/scheduler.ts` loads the engine with a
  dynamic `import()` only for the `order` schedule action, and only when the module is on. The
  background service (`scripts/orchestrator.ts`) and the API router are the two places that wire it in.
- The API router registers `orgRoutes` but answers 404 for them while the module is off.
- `src/app/(org)/layout.tsx` turns every module page into a 404 while it is off; the menu hides them.
- The orchestrator (`scripts/orchestrator.ts`) only runs the engine's tick when the module is on.
- Turning it off never deletes anything: its tables (departments, roles, orders, work items, runs,
  decisions) and migrations stay in the database.

Switch it on in **Settings → Features**.
