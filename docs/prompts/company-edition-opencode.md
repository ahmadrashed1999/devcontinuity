# OpenCode — Company Edition, Phases 3 to 7 (everything except the redesign)

Paste everything below the line into OpenCode, opened in this repository (`C:\work\old-session`, branch
`main`). Build it phase by phase, run the checks at the end of each phase, and stop for review after each
phase.

---

You are working on **DevContinuity** (`github.com/ahmadrashed1999/devcontinuity`), a Next.js app that
records what every AI coding agent did (Claude Code, Codex, Cursor, OpenCode, Gemini CLI…), lets people
search and continue that work, and runs an optional **AI organization** with a **Virtual Office**
(`/office`): departments, roles (AI employees), orders planned by a CEO role, tasks with handoffs, reviews
and owner decisions.

The goal is a product **any company can run on its own servers (AWS first)**, where **humans and AI agents
work together as roles** in one organization and one virtual office, and that is **easy to configure**.
Phase 1 (server mode on Postgres/S3/AWS) is **done and merged**. The UI/UX redesign (Phase 2) is
**deferred**: it will happen later in another tool. Your job is **Phases 3, 4, 5, 6 and 7** below.

## 0. Read first (mandatory)

1. `AGENTS.md`: this is **Next.js 16 with breaking changes**. Read the relevant guide in
   `node_modules/next/dist/docs/` before writing route, page or proxy code, and heed deprecation notices.
   Request handling lives in `src/proxy.ts` (the old "middleware").
2. `README.md`, `docs/USAGE.md`, `docs/DEPLOY-AWS.md`, `CHANGELOG.md` (Unreleased), `src/modules/org/README.md`.
3. Code you will build on: `prisma/schema.prisma`, `src/server/config.ts` (`serverMode()`, `apiToken()`),
   `src/server/db.ts`, `src/proxy.ts`, `src/app/api/[...path]/route.ts` (single catch-all router: `routes`
   array of `[method, pattern, handler]`, `dispatch()`), `src/server/api/v2.ts`, `src/server/api/live.ts`,
   `src/modules/org/api.ts`, `src/modules/org/office-api.ts`, `src/modules/org/server/engine.ts`,
   `src/modules/org/server/executors.ts`, `src/modules/org/server/seed.ts`, `src/server/audit.ts`,
   `src/server/security/vault.ts`, `src/server/security/redact*`, `src/server/storage.ts`,
   `src/server/live/connect.ts` and `bin/devcontinuity.mjs` / `scripts/dc.ts` (CLI), `scripts/mcp.ts`
   (stdio MCP server), `scripts/orchestrator.ts` (the worker), `src/lib/i18n.ts`, `src/lib/i18n-office.ts`,
   `infra/aws/*.tf`.

## 1. Facts about the current state (verified, 15 December 2026)

**Two modes, one codebase.**
- **Personal mode** (default): desktop app, SQLite (`data/devcontinuity.db`), localhost only, one shared
  token in `data/.api-token` (cookie `dc_token`, or `Authorization: Bearer`), one "owner" approves
  everything. Must keep working exactly as it does now.
- **Server mode** (`DEVCONTINUITY_MODE=server`, `serverMode()` in `src/server/config.ts`): Postgres from
  `DATABASE_URL`; office files in S3 when `DEVCONTINUITY_S3_BUCKET` is set (`src/server/storage.ts`:
  `listFiles`, `readText`, `writeText`, `removeFile`); the data folder on EFS; any number of web and worker
  copies.

**Database.**
- `prisma/schema.prisma` (SQLite) is the **only** schema you edit. `prisma/postgres/schema.prisma` is
  **generated** from it by `node scripts/postgres-schema.mjs`; a test fails if it is stale.
- Every model change needs: edit `prisma/schema.prisma` → run `node scripts/postgres-schema.mjs` → add a
  SQLite migration in `prisma/migrations/<timestamp>_<name>/` **and** a Postgres migration in
  `prisma/postgres/migrations/<timestamp>_<name>/`. Generate each with `npx prisma migrate diff`
  (`--from-migrations … --to-schema-datamodel … --shadow-database-url file:<temp>.db --script` for SQLite;
  for Postgres diff against a scratch database or write the SQL by hand from the SQLite one). Then
  `npx prisma generate`.
- Prisma generates **one client per provider**. Tests and `npm run build` use the SQLite client.
  `npm run test:postgres` (with `DEVCONTINUITY_TEST_PG_URL=postgresql://postgres@localhost:55432/postgres`)
  switches to the Postgres client, runs `tests/postgres.test.ts` in a temporary database it creates and
  drops, then restores the SQLite client.
- Postgres differences already handled: full-text search (`to_tsvector('simple', …)` GIN expression index,
  `searchEvents()` in `src/server/search.ts`), `contains` filters made case-insensitive by a Prisma
  extension in `db.ts`, raw SQL in `costs.ts`, `lock.ts` (`pg_advisory_xact_lock`), job recovery by
  heartbeat (`Job.updatedAt`). Any **new raw SQL must have both a SQLite and a Postgres version** (quote
  identifiers: `"WorkItem"`, `"createdAt"`; placeholders `?` vs `$1`).
- Prisma stores `DateTime` as UTC. Never use `now()` in raw SQL comparisons (the Postgres server time zone
  may not be UTC); pass JS `Date` values through Prisma instead.
- A local Postgres 18 is installed with Scoop but not running. For tests start a throwaway cluster in a
  temp folder, never the user's `PGDATA`:
  `initdb -D <tmp>/pg -U postgres -A trust -E UTF8` then `pg_ctl -D <tmp>/pg -o "-p 55432" -l <tmp>/pg.log start`.
  Stop it with `pg_ctl -D <tmp>/pg stop -m fast` when done.
- Prisma refuses `migrate reset` when run by an AI agent. Do not try to bypass that; create a new database
  instead.

**Workers.** `scripts/orchestrator.ts` is the worker. Work items, planning orders and schedules are
**leased** (`claimedBy`, `claimedUntil`; `claimWorkItem()`, `claimOrder()`, `recoverExpiredClaims()`,
`WORKER_ID`, `LEASE_MS` in `engine.ts`; compare-and-set in `scheduler.ts`). Keep every new background step
safe for several workers: claim with a conditional `updateMany` and check `count === 1`, or use
`withLock()` from `src/server/lock.ts`.

**Request security (`src/proxy.ts`).**
- Personal mode: localhost Host headers only, token cookie set when the UI loads, optional Cloudflare
  Access path for phone access (read-only, `x-dc-remote: 1`, see `remoteAllowed()` in the router).
- Server mode (`serverProxy()`): only hosts in `DEVCONTINUITY_PUBLIC_HOST`; `/api/health` open; browsers
  are signed in by the **AWS load balancer's OIDC** (`x-amzn-oidc-data`, verified by `verifyAlbOidc()`
  against `DEVCONTINUITY_ALB_ARN`); API clients send `Bearer DEVCONTINUITY_API_TOKEN`; without an ALB ARN
  a listed `localhost` gets the token cookie (docker compose). Today **everyone who passes sign-in acts as
  the owner**: there is no `User` model yet.
- The vault master key in server mode comes from `DEVCONTINUITY_VAULT_KEY` (base64, 32 bytes).
- The proxy bundle must stay small and self-contained (it does not import `src/server/*`).

**Organization model.** `Department` (has `budgetUsd`) → `Role` (`level` ceo/head/worker, `executor`,
`modelRoute`, `instructions`, `autonomy` L0–L3, `reportsToKey`) → `Order` → `WorkItem` (`dependsOn`,
handoff of finished results) → `Run`; `DecisionRequest` (owner approvals); `AuditEvent` (`actor` is a
string, `'owner'` today); `Notification`; `ChatThread`/`ChatMessage` (`roleKey`); a global kill switch
(`isKillSwitchOn()`); executors: API models through `src/server/ai/gateway.ts`, Claude Code, Codex,
OpenCode and owner-defined custom CLI agents in `executors.ts` (prompt passed on stdin or a file, never on
the command line).

**Agent capture.** Adapters in `src/server/adapters/` read agent data from the local disk; live hooks and
MCP installed by `devcontinuity connect <agent>` (`src/server/live/connect.ts`) post to
`http://localhost:3210/api/ingest/…` / `/api/otlp/…` with the local token. The MCP server is stdio
(`scripts/mcp.ts`).

**Infrastructure.** `Dockerfile.server` (web: migrate then `next start`; worker:
`node node_modules/tsx/dist/cli.mjs scripts/orchestrator.ts`), `docker-compose.yml`, Terraform in
`infra/aws` (ECS Fargate web + worker, RDS Postgres 17, S3, EFS, ALB + ACM + OIDC, one Secrets Manager
secret, CloudWatch). The Terraform has **never been applied or validated** (no Terraform here); run
`terraform fmt -check` and `terraform validate` if you can install Terraform, and say so if you cannot.

**UI.** Tailwind v4 tokens in `src/app/globals.css`, `@base-ui/react`, shadcn-style components in
`src/components/ui/` and `src/components/dc/` (`PageHeader`, `Shell`, …), `lucide-react`. English and
Arabic (RTL) for every string (`src/lib/i18n.ts`, `src/lib/i18n-office.ts`). Dark theme only.

**Checks.** `npm test` (Vitest, 126 pass, 7 Postgres tests skipped without a database), `npm run typecheck`,
`npm run build`, `npm run test:postgres`. `npm run lint` has **one pre-existing error** in
`src/modules/org/office-ui.tsx:508` (`react-hooks/set-state-in-effect`); do not add new lint errors.

**Known traps.**
- `next build` with a custom `NEXT_DIST_DIR` rewrites `tsconfig.json`; revert that before committing.
- `package-lock.json` uses 4-space indentation; npm rewrites it with 2. After any `npm install`, reformat
  with `node -e "const f='package-lock.json',fs=require('fs');fs.writeFileSync(f,JSON.stringify(JSON.parse(fs.readFileSync(f,'utf8')),null,4)+'\n')"`
  so the diff only shows real changes.
- Windows checkout with `core.autocrlf=true`; keep each file's existing line endings.

## 2. Rules for the whole program

- **One codebase, two modes.** Personal mode keeps working exactly as now (no sign-in screen, one owner,
  SQLite, zero setup). New features that only make sense for companies are server-mode only; the data
  model works in both.
- **Single-tenant**: one instance per company. No `organizationId`, no multi-company SaaS.
- **No redesign now.** Build every new screen with the **existing** components, tokens and page patterns
  (`PageHeader`, `Card`, `Table`, `Badge`, `Button`, `Dialog`, `Tabs`…). No new color classes such as
  `text-slate-*`/`bg-black/*`; use the token classes (`text-muted-foreground`, `bg-card`, `border-border`…).
  Keep pages simple so the later redesign can restyle them. Do not restyle existing pages.
- **Smallest complete change.** Reuse the gateway, engine, executors, audit, decisions, notifications,
  budgets, kill switch, Skills Shop pattern, `storage.ts`, `withLock`. No speculative abstractions.
- **Dependencies**: only when the alternative is a lot of security-sensitive code (OIDC, YAML, SMTP,
  AWS SDK clients). Before adding one, check it is maintained, works with Node 22 and this Next.js version,
  and read its docs. Load server-mode-only libraries with dynamic `import()` so personal mode does not
  pay for them (see `storage.ts`).
- **Security is never cut**: validate every input at API boundaries (types, lengths, enums, ids), keep
  secret redaction (`src/server/security/redact`), keep "text from files, transcripts and models is data,
  not instructions", keep prompts off command lines, least privilege everywhere, constant-time token
  comparison, hash every stored token (SHA-256 of a 32-byte random token is enough), never log secrets,
  CSRF: keep the same-origin check on API calls.
- **Permissions are checked centrally** in the API router, not per page and not per handler copy.
- **Every user-facing string in English and Arabic**, and every new screen must work in RTL.
- **Tests**: add tests for every new piece of logic (permission matrix, token hashing and revocation,
  approver routing, CSV and YAML validation, dry-run diff, engine waiting for humans, notifications,
  rate limits, retention). Postgres-specific code gets a case in `tests/postgres.test.ts`.
  At the end of every phase: `npm test`, `npm run typecheck`, `npm run build` and `npm run test:postgres`
  must pass.
- **Git**: one branch per phase from the latest `main` (`company/phase-3-people`, `company/phase-4-connector`,
  `company/phase-5-together`, `company/phase-6-config`, `company/phase-7-enterprise`), small commits with
  clear messages. **Do not add any `Co-Authored-By` line or AI attribution to commits.** **Never push.**
  **Do not merge into `main` yourself**: stop and let the owner review and merge
  (`git merge --no-ff`). Do not commit `devcontinuity-*.tgz`, `.claude/`, `.env*`, `data/`,
  `terraform.tfvars` or `*.tfstate`.
- **Verify for real**: run server mode against a throwaway Postgres (build with the Postgres client:
  `npx prisma generate --schema prisma/postgres/schema.prisma`, then
  `NEXT_DIST_DIR=.next-server DEVCONTINUITY_MODE=server … next build && next start -p 3299`, plus one or
  more workers), exercise the new APIs with `curl`, open new pages in a browser in English and Arabic,
  then stop what you started, drop the databases, delete `.next-server`, restore the SQLite client
  (`npx prisma generate`) and revert `tsconfig.json`. Report exactly what you could not verify.
- Update `CHANGELOG.md` (Unreleased), `README.md`, `docs/USAGE.md` and `docs/DEPLOY-AWS.md` as features land.

## 3. The plan

### Phase 3 — People, sign-in and permissions (server mode)

1. **Users.** Add `User` (id, email unique lower-case, name, status active/disabled, `isAdmin`, createdAt,
   lastSeenAt) and `Membership` (userId, departmentId or null for company-wide, level
   `admin` | `manager` | `member` | `viewer`). Add `UserSession` (hashed session id, userId, expiresAt,
   createdAt, lastUsedAt, userAgent) for app-managed sessions.
2. **Sign-in, three ways, all ending in the same `User`:**
   - **Load balancer OIDC** (already deployed): when `verifyAlbOidc()` succeeds, take `email`/`name` from
     the claims, find or create the `User` (auto-create only if `DEVCONTINUITY_AUTO_JOIN=1` or the email
     domain is in `DEVCONTINUITY_ALLOWED_DOMAINS`; otherwise show "ask an admin to invite you").
   - **App-level OIDC** for deployments without the ALB (Entra ID, Okta, Google Workspace), with PKCE and
     state/nonce checks, using a maintained library such as `openid-client` (read its docs first).
     Configured by `DEVCONTINUITY_OIDC_ISSUER`, `…_CLIENT_ID`, `…_CLIENT_SECRET`.
   - **Email magic link** for small companies: single-use, 15-minute, hashed tokens; SMTP settings from
     environment; rate-limited per email and per IP; same response whether or not the email exists.
   - The **first admin**: `DEVCONTINUITY_ADMIN_EMAILS` (comma-separated) become admins on first sign-in.
   - Sessions: `HttpOnly`, `Secure`, `SameSite=Lax` cookie with a random id stored hashed; sign-out
     deletes it; sessions expire. The proxy stays small: it only checks that a session cookie or bearer
     token is present and well-formed; the API router resolves and checks it against the database.
   - A minimal sign-in page (`/signin`) and "signed in as … / sign out" in the existing shell, with the
     existing components. No sign-in in personal mode.
3. **Access levels: Admin, Manager, Member, Viewer**, per department (a company-wide membership applies to
   all departments). Define one permission table in code (action → minimum level, and whether it is
   department-scoped), and enforce it **centrally in `dispatch()`**: every route declares its permission
   (add a 4th element to the route tuple or a lookup map; a route without one is denied in server mode,
   and a test fails if any route has none). Department-scoped routes resolve the department from the
   path or body. Hide UI actions the user may not perform (the API still refuses). Personal mode: the
   single owner is an admin of everything.
4. **People admin** (server mode, admins): list, invite (create user + memberships), change levels,
   disable. API first, then a simple page under Settings.
5. **Approvals go to the right person.** Add `assigneeUserId` (nullable) to `DecisionRequest`. When a
   decision is created, assign it to the named approver if the role or department has one, else to the
   department head (a manager of that department), else to admins. Only the assignee or an admin may
   answer. Personal mode: unchanged (the owner).
6. **Personal API tokens** replacing the single shared token in server mode: `ApiToken` (userId, name,
   `kind` user | connector | agent, SHA-256 hash, last 4 characters for display, createdAt, lastUsedAt,
   expiresAt, revokedAt). Show the token once on creation. Revocable from a page. `DEVCONTINUITY_API_TOKEN`
   stays as a break-glass admin token documented as such.
7. **Audit**: `AuditEvent` records the acting user or token (`actorUserId`, `actorTokenId`, keep `actor`
   text for personal mode). Every API action that changes data writes one.
8. Tests: permission matrix (each level × sample routes), route-coverage test, token hash/revoke/expiry,
   session expiry, magic-link single use and rate limit, approver routing, audit actor.

### Phase 4 — Linking every agent in the company

1. **Connector**: `devcontinuity connect --server https://ai.company.com` asks for (or opens a browser to
   create) a personal connector token, stores the server URL and token in the user's DevContinuity config
   (file permissions 0600), and makes the existing hooks, live capture and OTLP exporters post to the
   company server with `Authorization: Bearer <token>` instead of localhost. `devcontinuity disconnect
   --server` undoes it. Everything posted is attributed to the token's user.
2. **Privacy controls**, per company (admin) and per user: send **summaries only** or **full
   transcripts**; **secret redaction always on** (on the machine before sending and again on the server);
   **private projects** (by path pattern, set on the machine) never leave the machine. The connector
   enforces this before sending; the server refuses data that violates the company policy.
3. **Server-side ingest**: the server stores what connectors send (sessions, events, summaries) with the
   sending user, in Postgres, searchable with the existing search.
4. **Remote MCP server** over HTTP (streamable HTTP transport, at `/api/mcp`) with bearer-token auth and
   the user's permissions: search company knowledge, read sessions and handoffs, list and pick up tasks
   assigned to the user or their agents, post results. Reuse the tool logic of `scripts/mcp.ts` (move
   shared parts into `src/server/` rather than duplicating). Use the official MCP SDK if it supports this
   Next.js setup; read its docs first.
5. **Server-side agent runs**: in server mode, CLI executors (Claude Code, Codex, OpenCode, custom) run in
   an **isolated container per run** (an ECS `RunTask` with a dedicated task definition, network
   restricted, a fresh `git clone` of the company repository into the task, company API keys injected from
   Secrets Manager, results and diffs posted back through the API with a run-scoped token that expires
   when the run ends). The existing custom-agent configuration works unchanged. Respect department
   budgets and the kill switch (stop running tasks). Add the task definition and IAM permissions to
   `infra/aws`. Personal mode keeps running agents locally as today.
6. Tests: connector config, privacy filtering (summaries only, private projects, redaction), ingest
   attribution, MCP auth and permission checks, run-token scope and expiry, kill switch stopping runs
   (mock the ECS client).

### Phase 5 — Humans and agents together in the Virtual Office

1. A role (seat) is either a **person** (linked to a `User`) or an **agent** (linked to an executor): add
   `Role.kind` (`agent` | `human`) and `Role.userId`. Same org chart, same tasks, same handoffs, for example
   Writer (agent) → Reviewer (human) → Publisher (agent).
2. **The engine waits for humans**: when a work item's role is human, assign it to that person's inbox
   (status `waiting_human`), do not run an executor, and continue the chain when the person submits a
   result or approves/requests changes. Lease and claim rules still apply to agent steps.
3. **Inbox** (`/inbox`) for each person: decisions assigned to them, reviews, tasks assigned to them,
   mentions. One API (`GET inbox`) with counts for the shell badge.
4. **Presence** (online / away, from session activity) and **chat between humans and agents** in the same
   threads (`ChatMessage` gets `authorUserId`; agents reply as today; humans see each other's messages;
   `@mention` creates an inbox item).
5. **Notifications** to **Slack**, **Microsoft Teams** and **email**, webhooks first (incoming webhook URLs
   stored in the vault, per company and per user preferences), sent by the worker with retries, never
   including secrets. Reuse `notify()`.
6. **Scale**: one floor per department, the 2D view by default above a configurable number of seats,
   search and jump to anyone, pagination in every list API (cursor-based) and in the pages.
7. Office UI changes: show humans and agents clearly differently (avatar style and label), with the
   existing components; keep the 2D/3D office working; every new string in both languages.
8. Tests: engine chains with a human step, inbox contents and permissions, mentions, presence timeout,
   webhook payloads and retries (mock HTTP), pagination.

### Phase 6 — Easy configuration

1. **Setup wizard** (`/setup`, server mode, admins, shown until finished): company name, sign-in method,
   AI providers (reuse the providers settings), organization template, invite people. Plain pages with the
   existing components (the redesign will restyle it).
2. **Import people from CSV** (name, email, department, title, manager email): validate every row, show a
   preview with errors, then create users, memberships and human roles in one transaction. Limit file size
   and row count.
3. **Role catalog**: ready-made roles (Accountant, QA Engineer, Recruiter, Content Writer, Support Agent…)
   in the Skills Shop style (`src/lib/skills/`, `SkillsShop` component pattern), "Hire" creates the role in
   a chosen department. **Organization templates** (software company, agency, e-commerce) create
   departments and roles in one step.
4. **Configuration as a file**: export and import the whole organization (departments, roles, people,
   agents, rules, budgets, allowed agents, policies) as **YAML**, validated with a zod schema, with a
   **dry-run diff** (create / update / delete per item) shown before applying, applied in one transaction,
   audited. Secrets are never exported. Document the format with an example in `docs/`.
5. **Company policies**: allowed agents/executors, budget per department, autonomy limits per department,
   kill switch per department. Enforced in the engine and the executors, not only in the UI.
6. Tests: CSV parsing and validation, template application, YAML round trip (export → import = no
   changes), dry-run diff, invalid YAML errors, policy enforcement.

### Phase 7 — Enterprise readiness

1. **Encryption at rest with KMS**: a customer-managed KMS key in `infra/aws` for RDS, S3 (SSE-KMS), EFS,
   Secrets Manager and CloudWatch Logs.
2. **Data retention** settings (events, runs, audit, notifications) applied by the worker under a lock;
   **per-user export** (a ZIP of everything about one user) and **per-user delete** (with an audit record
   that survives).
3. **Rate limits** on sign-in, magic links, ingest, MCP and the API (per token and per IP), stored in the
   database so they hold across copies.
4. **Structured logs** (JSON lines with request id, user id, route, status, duration; no secrets) and
   basic **metrics** (requests, errors, job durations, queue depth) exposed for CloudWatch.
5. **Cost dashboard per department** (reuse `costOverview()` and `UsageRecord.departmentId`; budgets and
   alerts at thresholds).
6. **Large `Event` table**: retention plus Postgres partitioning or batched pruning, with indexes checked
   by `EXPLAIN` in `tests/postgres.test.ts`.
7. **Runbooks**: backup and restore (RDS point-in-time, S3 versions, EFS), disaster recovery, rotating
   `DEVCONTINUITY_API_TOKEN`, OIDC secrets and the vault key (add a re-encrypt command for the vault), and
   a **security overview** for customers (`docs/SECURITY-OVERVIEW.md`: data flows, what leaves employee
   machines, encryption, access control, audit, retention, sub-processors = the AI providers they choose).

## 4. How to start

1. Read section 0. Run `npm install`, `npm run setup`, `npm test` and `npm run typecheck` to confirm a green
   baseline (126 tests pass).
2. Reply to the owner with: your understanding in five lines, any question that blocks you, and the plan
   for Phase 3 (models, routes, permission table, libraries you want to add and why).
3. Then build Phase 3. At the end of each phase report: what changed, what you verified (commands, test
   counts, what you exercised in a running server, screenshots of new pages in English and Arabic), what
   you could not verify, and the branch name. Stop and wait for the owner to review and merge before the
   next phase. Never push.
