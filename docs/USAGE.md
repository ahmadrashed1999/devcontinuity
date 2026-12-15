# Using DevContinuity

This guide takes you from a fresh install to a working, cross-agent log in about ten minutes.
It covers personal mode on your own machine. To run DevContinuity as a shared company server,
see [DEPLOY-AWS.md](DEPLOY-AWS.md).

## 1. Install and start

The quickest way needs only Node.js 22.5+:

```bash
devcontinuity
```

It keeps its data in `~/.devcontinuity`, starts the UI and the background sync, and opens the browser. Every command below also works as `devcontinuity <command>` instead of `npm run dc -- <command>`.

From source:

```bash
git clone https://github.com/ahmadrashed1999/devcontinuity.git
cd devcontinuity
npm install
npm run setup
npm run build
npm run app
```

Open **http://localhost:3210**. Leave `npm run app` running: it serves the UI and keeps every agent in sync in the background.

| Platform | Run it | Start automatically |
| --- | --- | --- |
| Windows | `npm run tray` (tray icon) or `npm run app` | `npm run startup:install` (undo: `npm run startup:remove`) |
| macOS / Linux | `npm run app` | Add `npm run app` to your login items, a `launchd` agent or a `systemd --user` service |

To keep data somewhere else (an external disk, a synced folder), set `DEVCONTINUITY_DATA_DIR` in `.env.local` before `npm run setup`.

## 2. First import

Open **Import Center**. DevContinuity scans the usual locations of every supported agent, read-only, and shows what it found: number of sessions, size, and anything it cannot recover. Click **Import**.

- Nothing is moved or changed. Each source file is copied once into `data/archives/` and parsed from that copy.
- Imports are incremental. Re-running only processes sessions that changed.
- Agent data from another computer (a copied `.claude` or `.codex` folder) or a chat export (`.json`, `.jsonl`, `.zip`) can be imported from the same page.

After the first import, the background service picks up new sessions automatically, usually within a minute of an agent going quiet.

## 3. Connect the agents that need it

Open **Connected agents**. Agents with readable history (Claude Code, Codex, OpenCode, Antigravity, Cline, Copilot, Continue) are already covered. For the others:

1. Click **Connect** on the agent's card (Gemini CLI, Cursor, Windsurf…).
2. Review the preview: it lists every config file it will change.
3. Click **Apply**. The originals are backed up to `data/backups/agent-config/`.
4. Restart the agent.

From the command line the same thing is `npm run dc -- connect <agent>` (preview) and `npm run dc -- connect <agent> --yes` (apply).

Optional extras:

- **+ Telemetry** (Claude Code, Codex, Gemini CLI) adds exact token and cost data per session through OpenTelemetry.
- **MCP** is registered with every connection. It lets the agent call `recent_activity` before starting work and `log_summary` when it finishes. Add a line to your agent rules such as: *"Before starting, call DevContinuity `recent_activity` for this folder. When you finish a task, call `log_summary`."* (Project → **Agent rules** writes this into CLAUDE.md, AGENTS.md, the Cursor rules file and GEMINI.md for you.)

## 4. Daily use

**Overview** answers "what happened?": sessions per agent over the last two weeks, the latest sessions from every agent, and anything that needs you (a session that hit a usage limit, stopped mid-tool, or never got an answer).

**Sessions** lists everything. Click an agent chip to see only that agent; filter by project, outcome or date. Open a session to see its full timeline (prompts, answers, tool calls, output, errors), the files it touched, and the tasks it produced.

**Search** (the box at the top of every page) finds any text in any session: an error message, a command, a file name, a decision.

**Projects** groups sessions by repository, from every agent, with the current Git state, changed files and worktrees.

## 5. Continue work with another agent

When an agent stops on a usage, rate or billing limit, the **Overview** shows a card for it (and the bell a notification): one click continues the same work in your fallback agent (Settings → Agents). Any time you want to switch agents or get a second opinion:

1. Open the session (or the project) and choose **Continue**.
2. Pick the target agent. DevContinuity builds a briefing: the last request, the last answer, unfinished tasks, files changed, recent errors and the current Git state.
3. Review it (redacted secrets, secret-looking strings, e-mails and home paths are highlighted; untick anything you do not want to share), then copy it, or click **Open in Claude Code / Codex / OpenCode / Cursor** to start that agent in the right folder with the briefing loaded (Windows, macOS and Linux).

To make agents share memory on their own, connect them (step 3) and, in **Projects → project → Agent rules**, sync with *Shared memory* ticked: each agent then calls `project_context` when it starts and `log_summary` when it finishes.

`npm run dc -- handoff --project my-app --drop-in` writes the full package into the repository (`.devcontinuity/RESUME.md`), so any agent can be told "read `.devcontinuity/RESUME.md` and continue".

## 6. Verify what agents claimed

Agents often say "done" when they are not. Every such claim becomes a task marked **Needs checking**. **Verify & Triage** compares each claim with evidence (were the edits really made? does the commit exist?) and lets you run your test or build command. A task only becomes **Completed** when you confirm it.

## 7. Look back: Wrapped, comparison, skills

- **AI Coding Wrapped** shows a month or a year in numbers per agent and downloads a share image (`devcontinuity wrapped --month 2026-11` in a terminal).
- **Connected agents → Compare agents** puts completion, interruption and error rates, tools per prompt, files per session and cost per finished session side by side.
- **Skills Shop** lists the most useful MCP servers, skills and rules per agent with install steps for each agent.

## 8. Back up

**Backups** creates a snapshot of the database and knowledge (optionally the full archive). It can encrypt with a passphrase and copy to a synced folder (Google Drive, OneDrive, Dropbox) or Cloudflare R2.

## 9. The Virtual Office (optional)

The **Virtual Office** turns the AI organization into a room you can walk through: an office floor
where each desk is an employee with a role, its own rules, private files, tasks and chat, a meeting
room that splits an idea into sub-tasks for the right people, and a **Waiting for you** area where
you approve or edit the output before anything is executed.

**Run it**

```bash
npm run dev        # or: npm run app  (UI + background sync)
```

Open **http://localhost:3210/office**.

**Turn it on**

1. **Settings → Features → AI organization** (the module is off by default; its pages are a 404
   until it is on, and its data is kept when it is off).
2. Add a Claude API key in **Settings → Providers**, or put `ANTHROPIC_API_KEY=...` in `.env`;
   turn on AI in **Settings → AI** and test the connection. Employees call models through the
   provider routes; other providers (OpenAI, Gemini, OpenRouter, local Ollama/LM Studio) work too.
3. First visit: click **Create the office team** (or use **Organization → Create**). This adds the
   office department and its eight employees; existing roles are never overwritten.

**Use it**

- Click a desk to open the employee: instructions and autonomy, private files (text only, 1 MB),
  tasks with their real output, and chat. **Send to team as task** hands an idea to the CEO.
- Click the **meeting room**, write an idea and send it: the CEO writes a plan and it appears in
  **Waiting for you**. Approve it, ask for changes with a comment, or reject it.
- After approval the plan becomes sub-tasks per employee, executed in the background; their output
  appears grouped by employee in the meeting panel and in their Tasks tab.
- **Waiting for you** shows every pending decision (plans, deliverables, merges) with approve /
  revise / reject. Nothing is sent, published, paid for or merged without you.
- **Rules** edits each employee's system prompt (keep the "external actions are owner decisions"
  rule). **Library** collects every document and finished output. **Team chat** is answered by the
  Office Manager, who names who should handle what.
- The **2D / 3D** toggle is remembered per browser. 3D is loaded only when you switch to it; if the
  browser has no WebGL, the 2D floor is shown with a notice.

Employee files live in `data/office/<employee>/`. Deleting the office department or the module
never deletes those files.

## Company server (server mode)

Personal mode has no sign-in screen: one local owner. In server mode (`DEVCONTINUITY_MODE=server`)
each person signs in as themselves (load balancer OIDC, app-level OIDC or an email magic link) and
gets a role per department: Viewer, Member, Manager or Admin. Company admins manage people in
**Settings → People** (invite, change access levels, disable accounts). Everyone can create and
revoke personal API tokens in **Settings → API tokens**; `DEVCONTINUITY_API_TOKEN` stays as a
break-glass admin token for emergencies. Agent sessions (transcripts), search, Ask and the MCP
history tools are private: Members and Viewers see their own sessions, a department Manager also
sees the sessions of people in that department, and company-wide Managers and Admins see all.
Project-folder tools (docs, rules, test commands, drop-in hand-offs) only work in personal mode,
because a company server must not touch its own disk on a user's request. Decisions are routed to the department manager (or the
assigned approver, or admins). See [DEPLOY-AWS.md](DEPLOY-AWS.md) for setup and environment
variables.

## Humans and agents together (server mode)

A Virtual Office seat can be an AI agent or a person. In the office **Hire** panel choose *Person*
and link an active user; their desk shows a human marker and live presence (online/away). Tasks
assigned to a human seat wait for that person instead of calling a model, and a human reviewer
approves or requests changes from their inbox; the workflow then continues to QA, security and
owner review. Shared chat threads show who wrote each message; writing to a human seat delivers
the message to their inbox, and the person replies in the same thread.

**Inbox** in the sidebar lists your assigned decisions, reviews waiting for you, tasks assigned
to you and mentions (`@email`, `@name`). Counts appear as a badge. Reviewers can approve or request
changes; assignees submit a result. Company admins and the assigned person can act on a task.

**Settings → Notifications** configures company Slack and Microsoft Teams webhooks (admins) and
each person's own Slack/Teams webhooks and email preference. Webhook URLs are encrypted in the
vault and never shown again. Deliveries are queued and retried by the worker; email uses the same
SMTP settings as sign-in. People can opt in to email notifications for tasks, reviews and mentions.

The Virtual Office shows one floor per department (choose the department above the floor), search
jumps to a desk, and large teams start on the 2D floor by default. Configure the seat threshold in
**Settings → Organization limits** (`officeTwoDThreshold`, default 30) or with
`DEVCONTINUITY_OFFICE_2D_THRESHOLD`. Presence timeout defaults to 5 minutes and can be changed with
`DEVCONTINUITY_PRESENCE_TIMEOUT_MS`.

## Easy configuration (Setup page)

Open **Setup** in the sidebar (or `/setup`). In server mode it is available to company admins; in
personal mode the same wizard configures the local owner workspace.

- **Setup wizard:** five steps — company name, sign-in method, AI providers, organization template
  and inviting people. The company name appears in the sidebar. The selected sign-in method
  (AWS ALB, app-level OIDC or email magic links) must be configured in the environment and is the
  method offered on the sign-in page. The template step can turn on the AI organization module;
  the invite step imports people from CSV.
- **Organization templates:** Software company, Agency and E-commerce create ready-made
  departments and roles in one step. Existing keys are skipped, so applying a template never
  overwrites your edits.
- **Role catalog:** readable ready-made roles (Accountant, QA Engineer, Recruiter, …) can be added
  to any department from the Setup page or the Organization page.
- **CSV people import:** Settings → People (server mode) and the wizard accept a CSV with columns
  `name, email, department, title, manager` (`manager` is an email or name). Preview shows
  row-level errors; importing creates missing departments, accounts, department memberships and
  human seats with reporting lines. Existing users are linked instead of duplicated.
- **Configuration file (YAML):** export the whole organization as versioned YAML to keep in Git.
  Paste or upload a file, click **Preview changes** to see a field-level diff (creates, updates,
  removals for custom agents, unchanged count and warnings), then **Apply changes**. Applying
  requires the preview hash, refuses stale previews, and is upsert-based: departments, people and
  roles missing from the file are left unchanged. Supported sections: `company` (name, AI budget,
  policies), `departments` (with budgets), `people` (memberships), `agents` (custom agents),
  `roles` (executor, model route, instructions/rules, autonomy, allowed commands, reporting).
- **Company policies:** limit which agent executors roles may use, set the maximum autonomy level
  (roles above it are lowered immediately and cannot exceed it), edit department budgets and turn
  on per-department kill switches. A paused department keeps its queued tasks; running work is
  stopped back to the queue and isolated ECS runs for that department are stopped.

## Data, retention and costs (server mode)

Company admins set how long data is kept in **Settings → Data and retention**: session transcripts,
agent runs, the audit trail and notifications, each in days (empty = keep forever, the default).
In **Settings → People** each person has **Export data** (a ZIP of everything about them) and
**Delete person and data** (type their email to confirm; shared work stays, unassigned). The
**Costs** page shows each department's spending against its monthly budget; admins and managers
get an alert at 80% and 100%. Customers' security reviewers can read
[SECURITY-OVERVIEW.md](SECURITY-OVERVIEW.md); operators use [RUNBOOK.md](RUNBOOK.md).

## Connecting a machine to a company server

With server mode, create a personal API token of kind **Connector** in **Settings → API tokens**
and run `devcontinuity connect --server https://ai.company.com --token <token>` on the employee
machine. Hooks, MCP logs and OpenTelemetry exporters then post to the company server (attributed to
that user) instead of localhost. Add `--summaries` to send summaries only, or
`--private "**/my-private-project/**"` so matching folders never leave the machine. `devcontinuity
disconnect --server` removes it. The privacy policy is managed in **Settings → Connector**; agents
can also use the remote MCP endpoint `https://ai.company.com/api/mcp` with the same personal token.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| An agent shows 0 sessions | Check **Import Center** for its folder. Add non-default locations in **Settings → Agents**, or set `CLAUDE_CONFIG_DIR` / `CODEX_HOME` / `CONTINUE_GLOBAL_DIR`. |
| A connected agent logs nothing | Restart the agent after connecting. For Gemini CLI, run `/hooks` to confirm the hooks are listed. Live events land in `data/live/<agent>/`; check `data/logs/hook-errors.log`. |
| New sessions appear late | They are imported after about 45 seconds of quiet. **Import Center → Import** forces it. |
| Port 3210 is taken | `PORT=4000 npm run app` (and use that port in `connect`'s generated config). |
| `npm run setup` says the client could not be regenerated | DevContinuity is running and Windows locks the database engine. Stop it and run setup again, or ignore the warning: the existing client keeps working. |
| You want to start over | Stop DevContinuity and move or delete the `data/` folder. Your agents' own files are untouched either way. |
