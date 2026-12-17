# Changelog

All notable changes to DevContinuity are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[semantic versioning](https://semver.org/).

## [Unreleased]

## [2.2.0] - 2026-12-17

### Added

- **Landing page and guide on GitHub Pages:** a `pages` workflow deploys `site/` (English and
  Arabic) with the illustrated guide under `/guide/`; CI now also runs on macOS and pins Node
  22.14.0.
- **Host it on any server:** `docker-compose.prod.yml` (Postgres, web, worker and Caddy with
  automatic HTTPS), `scripts/server-env.mjs` to write `.env` with strong random secrets (it never
  overwrites an existing one), and the guide [docs/SELF-HOST.md](docs/SELF-HOST.md) (sign-in,
  connecting computers, updates, backups, troubleshooting).
- Server-mode home page: when a company has no agent work yet, it shows the two commands that
  connect a computer and a button that opens the token form with **Connector** already chosen.

- **Enterprise readiness (Phase 7):**
  - **Encryption with a customer-managed KMS key** in `infra/aws`: one key (yearly rotation)
    encrypts RDS, the S3 bucket (SSE-KMS), EFS, both Secrets Manager secrets and the CloudWatch log
    group. The database and file system are protected with `prevent_destroy`; moving an existing
    deployment is in `docs/RUNBOOK.md`.
  - **Data retention** (**Settings → Data and retention**, `GET/PUT /api/retention`): days to keep
    session transcripts, agent runs, audit and notifications (default: forever), applied by the
    worker every 15 minutes under a lock in bounded batches. It also clears expired sign-in links,
    sessions and stale rate-limit buckets.
  - **Per-person export and delete** (`GET /api/people/users/:id/export`,
    `DELETE /api/people/users/:id`, buttons in **Settings → People**). A deletion record without
    the email is always kept.
  - **API rate limits** stored in the database: per IP before sign-in, per token or person after,
    with `429` and `Retry-After`.
  - **Structured logs and metrics**: one JSON line per request (request id, user id, route pattern,
    status, duration; `x-request-id` header), job and queue-depth lines, all in CloudWatch Embedded
    Metric Format under the `DevContinuity` namespace.
  - **Department budgets on the Costs page** with alerts at 80% and 100% of a department's monthly
    budget.
  - **Large `Event` table**: retention deletes events in index-backed batches of 5,000; the
    Postgres tests check the plans with `EXPLAIN`.
  - **`npm run vault:rekey`** re-encrypts every stored secret with a new vault key in one
    transaction.
  - **Docs**: `docs/RUNBOOK.md` (backup and restore, disaster recovery, rotating the API token, OIDC
    secrets and the vault key) and `docs/SECURITY-OVERVIEW.md` for customers.

- **Easy configuration (Phase 6):**
  - **Setup wizard (`/setup`):** five guided steps for company name (shown in the sidebar), sign-in
    method (AWS ALB, app-level OIDC or email magic links, using the environment methods that are
    configured; the chosen method is enforced on `/signin`), AI providers (reusing the provider,
    route and budget settings), an organization template (with a one-click enable for the AI
    organization module) and inviting people from CSV. Setup state is saved in settings
    (`GET/PUT /api/setup`); admins only in server mode.
  - **CSV people import:** columns `name, email, department, title, manager`; a safe RFC-4180 CSV
    reader (quoted fields, BOM, CRLF), preview with row-level errors, and an atomic import that
    creates missing departments, user accounts, department memberships and **human seats**
    (`Role.kind = human`) with reporting lines resolved by manager email or name. Duplicate
    emails, disabled users, unknown managers and missing fields are reported before writing
    (`POST /api/people/import`). Available in the wizard and Settings → People.
  - **Role catalog and organization templates:** 12 ready-made roles in the Skills Shop style
    (Accountant, QA Engineer, Recruiter, Content Writer, Customer Support, Data Analyst, Sales
    Representative, Project Manager, Social Media Manager, UI/UX Designer, DevOps Engineer,
    Contract Reviewer) that can be added to any department, plus three complete templates
    (Software company, Agency, E-commerce) that create departments and roles in one step while
    skipping existing keys (`GET /api/org/catalog`, `POST /api/org/catalog/apply`,
    `GET /api/org/templates`, `POST /api/org/templates/apply`).
  - **Configuration as YAML (`/setup?tab=config`):** export the whole organization (company name,
    AI budget, policies, departments and budgets, people and memberships, custom agents, roles
    with rules/instructions, executor/model route, autonomy, allowed commands, reporting lines)
    as a versioned YAML file; paste or upload a file, see schema validation errors, preview a
    field-level dry-run diff (creates/updates/removes/unchanged plus warnings) and apply only with
    the preview hash (stale previews are refused with 409). Uses `zod` + `yaml`; import is
    upsert-based for departments/people/roles (omitted entities are kept and listed as warnings),
    custom agents are an exact list, and lowering the autonomy limit clamps existing roles
    (`GET /api/org/config`, `POST /api/org/config/preview`, `POST /api/org/config/apply`).
  - **Company policies (`/setup?tab=policies`):** allowed agent executors (null = all, or an
    explicit list of API/built-in/custom agents), maximum autonomy per role (enforced on role
    create/update, templates, catalog, YAML and the engine, and existing roles are lowered when
    the limit drops), department budgets editable in one place, and per-department kill switches
    that pause queued work, abort running runs/tasks and stop isolated ECS runs for that
    department while keeping the queue (`GET/PUT /api/org/policy`).
- **Humans and agents together in the Virtual Office (Phase 5):**
  - **Human seats:** a role is now either an agent or a person (`Role.kind`, `Role.userId`). Hire
    and profile editors in the Virtual Office let managers/admins create human seats, link an active
    person, and switch seat type. Human seats appear with distinct avatars/labels and live presence
    (online/away based on `User.lastSeenAt`, `DEVCONTINUITY_PRESENCE_TIMEOUT_MS`, default 5 min).
    In the engine, tasks assigned to a human seat wait in `waiting_human`; a human review step waits
    for the reviewer, and submitting/approving/requesting changes continues QA, security and owner
    review. Decision routing prefers a human head seat in the department before manager membership.
  - **Inbox (`/inbox`):** assigned decisions, reviews waiting for the person, tasks assigned to the
    person, and `@mentions`, with counts in the shell badge. API: `GET /api/inbox` (cursor
    paginated), `POST /api/inbox/tasks/:id/result` (submit, approve, request changes; assignee or
    company admin only), and mention read endpoints. Mentions resolve active people by email,
    local part, id or name, exclude the author, redact secrets and track read state. Shared chat
    threads store `ChatMessage.authorUserId`; a person filling a human seat replies on the human
    side of their seat thread and messages to the seat land in their inbox.
  - **Notifications:** `notify()` now also queues redacted Slack, Microsoft Teams and email
    deliveries (`OutboundNotification`). Company webhooks and each person's own webhooks/email
    preference are configured in **Settings → Notifications**; webhook URLs are validated,
    encrypted in the vault (`notify:company:*`, `notify:user:<id>:*`) and never returned. The
    worker delivers queued rows with atomic claims, exponential retry backoff up to 5 attempts,
    and never logs URLs or secrets. Email uses the existing `DEVCONTINUITY_SMTP_*` settings.
  - **Scale:** the Virtual Office shows one floor per department with a department selector, seat
    search with jump-to-desk, and a configurable 2D default threshold (`officeTwoDThreshold` in
    Settings → Organization limits, default 30, or `DEVCONTINUITY_OFFICE_2D_THRESHOLD`). List APIs
    (sessions, tasks, knowledge, orders, decisions, audit, notifications, inbox) support cursor
    pagination. Migration `20261215170000_humans_inbox` (SQLite and Postgres).
- **Company connector, remote MCP and isolated agent runs (Phase 4):**
  - `devcontinuity connect --server <url>` stores the company URL and a personal **Connector** token in
    `data/connector.json` (owner-only 0600 permissions) and makes the hook recorder (`scripts/hook.mjs`),
    MCP log tools and OpenTelemetry exporters post to the company server with
    `Authorization: Bearer <token>`. `devcontinuity disconnect --server` undoes it and points OTLP
    exporters back to localhost. `--summaries` / `--full` set the user's capture preference and
    `--private <patterns>` keeps private project paths on the machine.
  - **Privacy controls** per company (Settings → Connector, admins) and per user: full transcripts
    or summaries only; company summaries-only wins over user preferences. Secret redaction runs on
    the machine before upload (hooks, MCP/connector forwarding) and again on the server. Private
    project globs are filtered before sending. The server refuses raw transcripts when the company
    policy is summaries-only. Connector ingest (hook, event, OTLP, batch) stores sessions/events/
    summaries directly in Postgres, attributed to the token's user (`Session.userId`), redacted and
    searchable with the existing search (`prisma` migration `20261215150000_connector_runs`).
  - **Remote MCP over HTTP** at `/api/mcp` (streamable HTTP, official MCP TypeScript SDK v2 with
    stateless legacy fallback), authenticated with personal API tokens and the user's permissions.
    Tool logic moved to `src/server/mcp/tools.ts` and shared with the stdio server: search company
    history and knowledge, list sessions/handoffs/tasks, `pick_up_task` and `post_task_result`
    (department-scoped permissions), plus existing project context and log tools.
  - **Server-side agent runs (server mode):** CLI executors (Claude Code, Codex, OpenCode and custom
    agents via the existing configuration) run in an isolated ECS Fargate task per run instead of
    on the web/worker host. The worker issues a run-scoped expiring token (`dcrun_…`, SHA-256 stored
    on `Run`), starts a restricted task (`assignPublicIp: DISABLED`, dedicated security group), and
    the container (`scripts/run-task.ts`) fetches its prompt, clones the company repository fresh,
    runs the agent, and posts result/diff/log through `POST /api/runs/:id/report`; the token
    expires immediately when the run ends. Department and global budgets are checked before launch;
    the kill switch stops running tasks (`StopTask`) and expires their tokens. Terraform adds the
    runner task definition, security group, IAM permissions, runner secret and app environment
    variables (`DEVCONTINUITY_RUNNER_*`). In server mode the worker no longer scans the server's own
    local agent folders; employee machines send their data with the connector. Personal mode still
    runs agents locally and auto-syncs as before.
- **People, sign-in and permissions (server mode, Phase 3):**
  - `User`, `Membership` (per department, or company-wide, at Admin / Manager / Member / Viewer),
    `UserSession` (hashed session ids, HttpOnly Secure SameSite=Lax cookie, 30-day expiry),
    `ApiToken` (personal tokens, only SHA-256 stored, revocable and expiring, shown once) and
    `MagicLinkToken` tables, plus `DecisionRequest.assigneeUserId` and
    `AuditEvent.actorUserId`/`actorTokenId` (migration `20261215130000_people_auth`).
  - Three ways to sign in, all ending in the same `User`: the load balancer's OIDC
    (`x-amzn-oidc-data`, auto-create only for `DEVCONTINUITY_AUTO_JOIN=1`, allowed email domains or
    admin emails; otherwise "ask an admin to invite you"), app-level OIDC with PKCE, state and
    nonce checks via `openid-client` (`DEVCONTINUITY_OIDC_*`), and single-use 15-minute email magic
    links (`DEVCONTINUITY_SMTP_*`, rate limited per email and per IP, same response whether or not
    the email exists, via `nodemailer`). `DEVCONTINUITY_ADMIN_EMAILS` become admins on first
    sign-in. Minimal `/signin` page plus "signed in as … / sign out" in the shell.
  - One permission table (`src/server/auth/permissions.ts`) with four levels and department-scoped
    and company-wide actions. Every API route declares its permission as the 4th tuple element
    (a test fails if any route is missing one); the router enforces it centrally and resolves
    department-scoped routes from the path or body. Routes with no declared action are refused in
    server mode. Admin-only settings tabs and actions are hidden in the UI.
  - **People admin** (server mode, company admins): Settings → People lists users, invites people
    with memberships, changes levels, disables/enables accounts (sessions are deleted; the last
    active admin cannot be removed).
  - **Approver routing:** new decisions are assigned to the named approver, the role's linked
    human (when a role is a human seat), a manager of the department, or else admins
    (`assigneeUserId = null`). Only the assignee or a company admin may answer; non-admins only see
    decisions assigned to them.
  - **Personal API tokens** (Settings → API tokens) with kind user/connector/agent, expiry, last 4
    characters for display and revocation. `DEVCONTINUITY_API_TOKEN` remains as the break-glass
    admin token. Audit events record the acting user or token; any mutating API route without its
    own audit entry gets one centrally.
  - `GET /api/auth/methods`, `GET /api/auth/me`, `POST /api/auth/signout`, magic-link and OIDC
    routes; `GET/POST/PATCH/DELETE /api/people…` and `/api/tokens…`.
- **Server mode for companies** (`DEVCONTINUITY_MODE=server`), next to the unchanged personal mode:
  Postgres instead of SQLite (`prisma/postgres/schema.prisma` is generated from
  `prisma/schema.prisma` by `scripts/postgres-schema.mjs`; migrations in `prisma/postgres/migrations`;
  full-text search with a GIN `tsvector` index), office files in S3 (`DEVCONTINUITY_S3_BUCKET`),
  any number of web and worker copies (work items, planning orders and schedules are leased to one
  worker; stalled leases are requeued), single sign-on through the AWS load balancer (OIDC) plus a
  bearer token for API clients, and `GET /api/health`. See [docs/DEPLOY-AWS.md](docs/DEPLOY-AWS.md).
- `Dockerfile.server` (one image for web and worker, non-root), `docker-compose.yml` (web, worker,
  Postgres) and Terraform for AWS in `infra/aws` (ECS Fargate, RDS Postgres, S3, EFS, ALB with
  ACM and OIDC, Secrets Manager, CloudWatch).
- `npm run test:postgres` runs the server-mode tests against a real Postgres
  (`DEVCONTINUITY_TEST_PG_URL`).
- Migration `20261215120000_worker_claims`: `WorkItem` and `Order` get `claimedBy`/`claimedUntil`,
  `Job` gets `updatedAt` (refreshed every minute while a job runs).

- **Virtual Office** (`/office`, part of the optional AI organization module): a 2D top-down office
  (switchable to 3D, loaded on demand) where every desk is an AI employee — Office Manager,
  Accountant, Lead Generation, Content Writer, Designer, Video Editor, Ads Manager and File
  Organizer — each with its own rules, private text files, tasks and chat thread. Adds a meeting
  room that turns an idea into CEO-planned sub-tasks for the right employees, a **Waiting for you**
  area (approve / revise / reject) built on the existing decision workflow, an org chart, a rules
  editor, a document library and team chat. Employees produce documents only; sending, publishing,
  paying and posting ads remain owner decisions.
- `ChatThread.roleKey` (migration `20261120090000_office_chat_thread_role`) links a thread to one
  employee (`team` and `meeting` are reserved keys).
- Office data folder `data/office/<roleKey>/` for employee files, validated against path traversal
  and limited to `.md`, `.txt`, `.csv`, `.json` up to 1 MB.
- 3D office with React Three Fiber and drei (`three`, `@react-three/fiber` and
  `@react-three/drei` pinned to exact versions); client-only dynamic import, so it never runs on the
  server and its chunk is not downloaded until 3D is selected.

- **Install from GitHub**: `npm install -g github:ahmadrashed1999/devcontinuity` (or `npx github:…`). A new
  `prepare` script builds the app once when npm installs it from Git and makes the build portable;
  a checkout that already has a build skips it.
- **Any agent per employee**: the employee panel and the Hire dialog pick the agent that does the work
  (API model, Claude Code, Codex, OpenCode or a custom agent). **Office → Agents** adds any command-line
  agent (command, arguments, prompt on stdin or in a `{promptFile}`), with editable presets for Gemini
  CLI, Qwen Code and Aider. The prompt is never put on the command line.
- **Handoffs**: a task now receives the finished results of the tasks it depends on ("Input from
  teammates"), so a chain such as Content Writer → Designer → Ads Manager builds on each step.

### Fixed

- Email sign-in links failed with "Cross-origin request rejected": `Referrer-Policy: no-referrer`
  made browsers post the confirm form with `Origin: null`. It is now `same-origin`.
- The people CSV import refused anyone whose manager had an account but no seat (usually the admin
  doing the import). The person is now imported with a warning and no reporting line.
- After the setup wizard, the sidebar now shows the company name and the Organization section
  without a reload.
- Server mode no longer shows personal-only text: the "Local-first" footer, the Import Center
  prompt on an empty home page, and "on this PC" in the AI providers help.
- Setup, Inbox and Sign in pages have proper browser tab titles.

- A repeated notification with the same de-duplication key is no longer sent to Slack, Teams or
  email again.
- **Security review of the Company Edition (Phases 3–6):**
  - Agent sessions are private in server mode: Members and Viewers see only their own sessions,
    department Managers also see their department's people, company-wide Managers and Admins see
    all. Applies to the session pages and API, search, Ask (threads now have an owner) and MCP.
  - Sign-in accepts only verified emails (`email_verified`), for app-level OIDC and the load
    balancer; `DEVCONTINUITY_OIDC_EMAIL_TRUSTED=1` for single-tenant Entra ID.
  - The return address after sign-in can no longer send people to another site (`/\host`).
  - Email sign-in links are used only when the Sign in button is pressed (mail scanners no longer
    use them up). The per-IP limit uses the address the load balancer saw.
  - Slack and Teams webhook URLs must point at Slack or Microsoft hosts (no requests to internal
    services).
  - Routes that work on project folders or run test commands on this machine are off in server
    mode, so a crafted project path cannot point them at the server's own disk.
  - Two people answering the same decision at once: only the first answer counts.

- Document tasks ignored the employee's agent and always used the API model; they now run on the chosen
  CLI agent in an empty scratch folder.
- Installed copies (npm/npx) could not start the background worker or CLI: tsx does not apply the
  `@/` path alias inside `node_modules`, so `scripts/_env.ts` now maps it.
- The README and in-app hints said `npx devcontinuity`, which is not on npm; they now use the GitHub
  install and the `devcontinuity` command, and the MCP fallback runs the GitHub package.
- Office WASD movement works on any keyboard layout (Arabic included), follows the camera in follow
  view and no longer spins the camera; the Changes page runs its Git calls in parallel.

### Changed

- The default organization now seeds an eighteenth department, **Virtual Office**, with eight roles.
  The existing `tests/org.test.ts` seed-count expectation was updated from 17 to 18.

## [2.1.1] - 2026-11-19

The first release published to npm.

### Added

- **Skills Shop** expanded to a curated catalog of 107 skills, MCP servers, plugins, extensions,
  sub-agent packs, rules and tools for ten agents, in 18 categories (skills packs, code review,
  testing, browser automation, frontend, docs, web search, memory, code intelligence, databases,
  DevOps, security, monitoring, data science, mobile, project management, documents, rules), with
  benefits, install steps for each agent, usage examples and top picks per agent. Includes Ponytail,
  Superpowers, Spec Kit, OpenSpec, Anthropic's official plugins and skills, and official MCP servers
  from GitHub, Microsoft, Google, AWS, Cloudflare, Vercel, Stripe and others; every install command
  was checked against the item's own repository or docs. Filter by agent, category and type, show
  official items only, sort by GitHub stars or name, and spot popular items (10k+ stars). Skills
  repositories install in every agent through the open `npx skills` CLI. Still copy-only.
- Arabic for the Settings panels (AI providers, routes, budget, prices, agent programs, AI
  organization limits and phone access), with commands and environment variables kept
  left-to-right; copy boxes in the Skills Shop no longer cover the start of a command in Arabic, and
  tab bars no longer show a stray scrollbar.

## [2.1.0] - 2026-11-19

The first public release (GitHub only; not published to npm).

### Added

- **One-command install:** `npx devcontinuity` sets up `~/.devcontinuity`, applies the database
  migrations, starts the web UI and the background service and opens the browser. Every CLI command
  works the same way (`npx devcontinuity connect windsurf`, `agents`, `search …`), and
  `npx devcontinuity mcp` runs the MCP server. Agents connected from an npm installation use stable
  copies of the hook recorder and MCP launcher in the data folder, so they keep working after npx
  clears its cache.
- Release tooling: `npm run pack:check` packs the package, scans it for private paths, installs it
  into an empty folder and starts it against a scratch data folder; a `release` workflow does the
  same on every `v*` tag and attaches the tarball to a GitHub release.
- **Automatic handoff when an agent hits its limit:** sessions that stop on a usage, rate or billing
  limit raise a notification and an Overview card ("Claude Code hit its limit in … — Continue in
  Codex") that opens the next agent with the briefing, or copies it. Preferred fallback agent in
  Settings → Agents.
- Opening an agent with a briefing now works on macOS (iTerm or Terminal) and Linux
  (x-terminal-emulator, gnome-terminal, konsole, xfce4-terminal, kitty, alacritty, xterm).
- **Review before sharing:** briefings and handoff packages show the exact text first, highlight
  redacted secrets, secret-looking strings, e-mail addresses and home-folder paths, and let you leave
  out sections or whole files.
- **Shared memory across agents:** the `project_context` MCP tool (and a richer `recent_activity`)
  summarizes what every agent did in a project, open tasks and last errors; the Agent rules sync can
  tell agents to call it at the start and `log_summary` at the end.
- **AI Coding Wrapped** (`/wrapped`, `dc wrapped --month|--year`): a month or year in numbers per
  agent, with a 1200×630 share image drawn in the browser, in English or Arabic.
- **Compare agents:** completion, interruption and error rates, tools per prompt, files per session
  and cost per finished session, with "not enough data" for small samples.
- **Skills Shop** (`/skills`): a curated catalog of the best MCP servers, skills, plugins, rules and
  extensions per agent, by category, with benefits, install steps for ten agents and usage examples.
- **More agents:** Aider, ChatGPT and Claude.ai data exports, Zed (experimental), and live-capture
  recipes for Qwen Code, Copilot CLI and Kiro (experimental).
- Claude Code sessions now record token usage.
- **Hosted demo readiness:** `DEVCONTINUITY_DEMO=1` read-only mode with a Demo ribbon, a Dockerfile
  and docs/DEMO.md.
- README hero GIF (`npm run demo:gif`), refreshed screenshots, and `npm run demo:rtl` (Arabic layout
  check at phone and desktop width).
- Community files: issue and pull request templates, code of conduct, roadmap with good first
  issues, and a launch kit.

### Changed

- The experimental AI organization moved into `src/modules/org` with its pages under `app/(org)`;
  while it is off its pages and API answer 404. Its data and migrations are unchanged. The Prompts
  and Schedules pages no longer create the org chart.
- Every remaining page (Tasks, Import Center, Settings, Handoff, Projects, Knowledge, Worktrees,
  Verify, Costs, Prompts, Backups) is translated into Arabic.
- Manual imports from the CLI raise the same limit and error notifications as the background sync.

### From the 2.1 development history

- Captures, searches and continues the work of Claude Code, Codex, OpenCode, Antigravity,
  Cline/Roo/Kilo, GitHub Copilot Chat, Continue, Gemini CLI, Cursor, Windsurf and any tool that can
  send an HTTP request.
- Adapters for every agent with readable history; originals are only read through byte-for-byte safe
  copies.
- Live capture for the rest: a dependency-free hook recorder, an OpenTelemetry receiver, an HTTP
  ingest API and MCP log tools, with connect/disconnect that previews and backs up agent configs.
- Web UI (English and Arabic, works on phones), CLI and MCP server.
- Continuation briefings and handoff packages for any agent, evidence-based verification of agent
  claims, Git worktree analysis, backups.
- Optional experimental AI organization module, off by default.
- Cross-platform setup and launcher (`npm run setup`, `npm run app`); Windows tray icon.
- `typecheck` generates Next.js route types first, so a fresh clone type-checks.
- README screenshots, banner and a reproducible fictional demo workspace (`npm run demo`,
  `npm run demo:screenshots`).

[2.1.1]: https://github.com/ahmadrashed1999/devcontinuity/releases/tag/v2.1.1
[2.1.0]: https://github.com/ahmadrashed1999/devcontinuity/releases/tag/v2.1.0
