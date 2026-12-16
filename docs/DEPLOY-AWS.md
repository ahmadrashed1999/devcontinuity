# Deploy DevContinuity on AWS (server mode)

DevContinuity runs in two modes from one codebase:

- **Personal mode** (default): a desktop app on your own machine. SQLite, localhost only, nothing to configure.
- **Server mode** (`DEVCONTINUITY_MODE=server`): one instance per company, in the company's own AWS account. Postgres, files in S3 and a shared file system, single sign-on at the load balancer, any number of web and worker copies.

This guide sets up server mode with the Terraform in [`infra/aws`](../infra/aws).

## What gets created

| Piece | AWS service | Notes |
| --- | --- | --- |
| Web app (UI + API) | ECS Fargate service `web` | 2 copies by default, private subnets, applies database migrations when it starts |
| Background worker | ECS Fargate service `worker` | Plans orders, runs tasks, runs schedules. Several copies are safe: each task, plan and schedule is leased to one worker |
| Encryption key | KMS | One customer-managed key (`alias/<name>-data`, yearly rotation) encrypts the database, bucket, file system, secrets and logs |
| Database | RDS Postgres 17 | Encrypted with the KMS key, Multi-AZ, 14 days of automated backups, deletion protection, final snapshot |
| Office files | S3 bucket | Private, versioned, SSE-KMS, accessed only through the task role |
| Data folder | EFS | Encrypted with the KMS key, shared by every copy, AWS Backup on (archives, handoffs, knowledge, worktrees) |
| HTTPS and sign-in | Application Load Balancer + ACM | TLS 1.2/1.3, HTTP redirected to HTTPS, OIDC single sign-on (Entra ID, Okta, Google Workspace) |
| Secrets | Secrets Manager | One secret: database URL, API token, vault key. Only ECS can read it |
| Logs and metrics | CloudWatch Logs | `/ecs/<name>`, 30 days, encrypted with the KMS key. JSON log lines; request, error, job and queue metrics appear under the `DevContinuity` namespace |
| Image | ECR | Scan on push |

Why Terraform: it is the tool most company platform teams already review and run, `terraform plan` shows every change before it happens, and it adds no build step to this repository. The module deploys into an existing VPC, because companies usually have one with their own network rules.

## Before you start

- An AWS account and a VPC with two public and two private subnets in different zones. The private subnets need outbound internet (a NAT gateway) to reach AI providers and pull the image.
- An ACM certificate in the same region for the host name you will use (for example `ai.example.com`).
- An OIDC app in your identity provider (Microsoft Entra ID, Okta or Google Workspace). Register the redirect URI `https://<your host>/oauth2/idpresponse` and note the issuer, the authorization, token and user-info endpoints, the client ID and the client secret.
- Terraform 1.6 or newer, the AWS CLI and Docker on the machine you deploy from.

## Deploy

1. Fill in the settings:

   ```sh
   cd infra/aws
   cp terraform.tfvars.example terraform.tfvars   # then edit it; never commit it
   terraform init
   ```

2. Create the registry first, then build and push the image:

   ```sh
   terraform apply -target=aws_ecr_repository.app
   REPO=$(terraform output -raw ecr_repository_url)
   aws ecr get-login-password | docker login --username AWS --password-stdin "${REPO%%/*}"
   docker build -f ../../Dockerfile.server -t "$REPO:latest" ../..
   docker push "$REPO:latest"
   ```

3. Create everything else:

   ```sh
   terraform apply
   ```

4. Point your host name at the load balancer (`terraform output alb_dns_name`, a CNAME or a Route 53 alias).
5. Open `https://<your host>`. You are sent to your identity provider, then to DevContinuity.

To update: build and push a new image (use a new `image_tag` for an easy rollback), then `terraform apply`. ECS replaces the copies one by one and rolls back automatically if the new ones fail their health checks.

## Who can get in

- **People** sign in as individual users and have access levels (Admin, Manager, Member, Viewer)
  per department; a company-wide membership applies to every department.
  - With the load balancer OIDC set up by the Terraform, people sign in at the load balancer. The
    app verifies the `x-amzn-oidc-data` header on every request and takes the email and name from
    its claims. A new email gets an account automatically only when `DEVCONTINUITY_AUTO_JOIN=1`,
    its domain is listed in `DEVCONTINUITY_ALLOWED_DOMAINS`, or it is in
    `DEVCONTINUITY_ADMIN_EMAILS`; otherwise the person sees "ask an admin to invite you" and a
    company admin invites them in **Settings → People**.
  - Without the load balancer, configure app-level OIDC (`DEVCONTINUITY_OIDC_ISSUER`,
    `DEVCONTINUITY_OIDC_CLIENT_ID`, `DEVCONTINUITY_OIDC_CLIENT_SECRET`) and/or email magic links
    (`DEVCONTINUITY_SMTP_*`). The `/signin` page shows the available methods.
  - Only **verified** emails sign in: the identity provider must send `email_verified: true`
    (Google Workspace, Okta and Cognito do). Entra ID sends no `email_verified` claim: there, use a
    single-tenant issuer (`https://login.microsoftonline.com/<tenant-id>/v2.0`, never `common`) and
    set `DEVCONTINUITY_OIDC_EMAIL_TRUSTED=1`. The same rule applies to the load balancer's claims.
  - Email sign-in links open a page with a **Sign in** button; the link is used when it is pressed,
    so mail scanners that open links do not use it up.
  - The first admins are the emails in `DEVCONTINUITY_ADMIN_EMAILS` (comma-separated); they become
    admins on first sign-in. Admins manage people (invite, change levels, disable) and settings.
  - Sessions are HttpOnly, Secure, SameSite=Lax cookies; only their SHA-256 is stored in Postgres.
    Signing out deletes the session. Sessions expire after 30 days.
- **People's scripts and agents** use personal API tokens created in **Settings → API tokens**
  (kind user/connector/agent, optional expiry, revocable). The token is shown once; only its
  SHA-256 and last 4 characters are stored.
- **Break-glass token:** `DEVCONTINUITY_API_TOKEN` in the app secret
  (`terraform output app_secret_arn`) is still accepted as an admin bearer token for emergencies.
  Treat it like a password and rotate it if needed. On docker compose (listed localhost without a
  load balancer) it is also used for the local break-glass browser session.
- Only the configured host name is served. `/api/health`, `/signin` and `/api/auth/*` are public;
  everything else needs a sign-in or a token. `/api/health` returns only `ok`, the version and the
  mode.

## Configuration reference

Server mode is configured with environment variables only. The Terraform sets all of them.

| Variable | Required | Meaning |
| --- | --- | --- |
| `DEVCONTINUITY_MODE` | yes | `server` |
| `DATABASE_URL` | yes | `postgresql://…` connection string |
| `DEVCONTINUITY_PUBLIC_HOST` | yes | Host names to serve, comma-separated (for example `ai.example.com`) |
| `DEVCONTINUITY_API_TOKEN` | yes | Break-glass admin bearer token for API clients; the same for every copy |
| `DEVCONTINUITY_VAULT_KEY` | yes | 32 random bytes, base64 (`openssl rand -base64 32`). Encrypts the AI provider keys and OIDC state cookies. Rotate it only with `npm run vault:rekey` (see [RUNBOOK.md](RUNBOOK.md)) |
| `DEVCONTINUITY_ALB_ARN` | on AWS | ARN of the load balancer that signs people in. Without it, people use app-level OIDC or magic links (or listed localhost gets the break-glass cookie for docker compose) |
| `DEVCONTINUITY_ADMIN_EMAILS` | no | Comma-separated emails that become company admins on first sign-in; can always bootstrap an account |
| `DEVCONTINUITY_ALLOWED_DOMAINS` | no | Comma-separated email domains that get an account automatically on first sign-in |
| `DEVCONTINUITY_AUTO_JOIN` | no | `1` lets any email that signs in get an account |
| `DEVCONTINUITY_OIDC_ISSUER` | no | App-level OIDC issuer URL (when not using the ALB) |
| `DEVCONTINUITY_OIDC_CLIENT_ID` | no | App-level OIDC client ID |
| `DEVCONTINUITY_OIDC_CLIENT_SECRET` | no | App-level OIDC client secret |
| `DEVCONTINUITY_OIDC_EMAIL_TRUSTED` | no | `1` accepts emails from a provider that sends no `email_verified` claim (single-tenant Entra ID only) |
| `DEVCONTINUITY_OIDC_REDIRECT_URI` | no | Override redirect URI (default `<origin>/api/auth/oidc/callback`) |
| `DEVCONTINUITY_SMTP_HOST` | no | SMTP host for email magic links |
| `DEVCONTINUITY_SMTP_PORT` | no | SMTP port (default 587; 465 uses TLS) |
| `DEVCONTINUITY_SMTP_SECURE` | no | `1` forces TLS (automatic for port 465) |
| `DEVCONTINUITY_SMTP_USER` / `DEVCONTINUITY_SMTP_PASS` | no | SMTP credentials |
| `DEVCONTINUITY_SMTP_FROM` | no | From address for sign-in emails (defaults to SMTP user) |
| `DEVCONTINUITY_PUBLIC_URL` | no | Public base URL used in sign-in emails and OIDC redirects |
| `DEVCONTINUITY_S3_BUCKET` | no | Keep office files in this bucket (credentials from the AWS default chain, for example the ECS task role). Without it they stay in the data folder |
| `DEVCONTINUITY_S3_PREFIX` | no | Key prefix inside the bucket |
| `DEVCONTINUITY_DATA_DIR` | no | Data folder; `/data` in the image (EFS on AWS) |
| `DEVCONTINUITY_RUNNER_CLUSTER` | on AWS | ECS cluster name for isolated CLI agent runs |
| `DEVCONTINUITY_RUNNER_TASK_DEFINITION` | on AWS | Runner task definition ARN started by the app |
| `DEVCONTINUITY_RUNNER_SUBNETS` | on AWS | Comma-separated private subnets for runner tasks |
| `DEVCONTINUITY_RUNNER_SECURITY_GROUPS` | on AWS | Runner security group (no inbound, HTTPS egress only) |
| `DEVCONTINUITY_RUNNER_CONTAINER` | no | Container name in the runner task (`runner`) |
| `DEVCONTINUITY_RUNNER_REPO_URL` | no | Company repository cloned fresh into each code run |
| `DEVCONTINUITY_RUNNER_REPO_REF` | no | Optional branch/tag for the clone |
| `DEVCONTINUITY_PUBLIC_URL` | no | Public base URL used in sign-in emails, OIDC redirects and runner callbacks |
| `DEVCONTINUITY_PRESENCE_TIMEOUT_MS` | no | Online/away presence window for humans in the office (default `300000`, 5 minutes) |
| `DEVCONTINUITY_LOG_FORMAT` | no | `json` turns on structured logs and metrics outside server mode (they are always on in server mode) |
| `DEVCONTINUITY_SERVICE` | no | Name in the `Service` metric dimension (default `web`, or `worker` for the orchestrator) |
| `DEVCONTINUITY_OFFICE_2D_THRESHOLD` | no | Seat count above which the Virtual Office starts on the 2D floor (default 30; also settable as `officeTwoDThreshold` in Settings) |

Personal API tokens are created in **Settings → API tokens**; people are managed in **Settings →
People** by company admins. Privacy controls (full transcripts or summaries only) are in
**Settings → Connector**. Slack, Microsoft Teams and email notifications are configured in
**Settings → Notifications**; webhook URLs are stored encrypted in the vault and each person can
set their own preferences. Humans and agents share Virtual Office seats, the `/inbox` page and
chat threads (see `docs/USAGE.md`). Company admins can open **Setup** (`/setup`) to run the setup
wizard, apply an organization template, add ready-made roles from the catalog, import people from
CSV, manage the organization as a YAML file (schema-validated, dry-run diff before applying) and
set company policies: allowed agent executors, maximum autonomy, department budgets and
per-department kill switches. The Terraform does not set the optional sign-in variables yet; add them
to the app secret if you use app-level OIDC, magic links or auto-join domains.

## Connecting employee machines (company connector)

On each employee machine, create a personal API token of kind **Connector** in
**Settings → API tokens**, then run:

```sh
devcontinuity connect --server https://ai.example.com --token <connector-token>
# optional: --summaries (keep only summaries), --private "**/private/**,/home/me/secret/**"
```

The connector settings live in `data/connector.json` with owner-only permissions (0600). Hooks
(`scripts/hook.mjs`), MCP log calls and OpenTelemetry exporters then send to the company server
with `Authorization: Bearer <token>` instead of localhost. The connector applies the company/user
capture policy on the machine (private project patterns never leave the machine, secrets are
redacted before sending and again on the server, summaries-only strips transcripts). The server
refuses uploads that violate a summaries-only policy. Every ingested session and event is stored in
Postgres attributed to the token's user and is searchable in DevContinuity. `devcontinuity
disconnect --server` removes the connector settings and points OTLP exporters back to localhost.

Agents can also use the **remote MCP endpoint** at `https://ai.example.com/api/mcp` (streamable
HTTP) with the same personal API token as `Authorization: Bearer <token>`. It exposes the shared
tools: search company history/knowledge, read sessions and handoffs, list tasks, pick up a queued
task, post a result, and log summaries. Permissions follow the token user's memberships (for
example picking up unassigned tasks needs Member access in that department).

## Server-side agent runs

In server mode, CLI executors (Claude Code, Codex, OpenCode and custom agents configured in the
Office → Agents screen) no longer run on the web/worker container. Each task starts an isolated
Fargate task (`<name>-runner`) with no inbound network access and HTTPS-only egress, clones the
company repository fresh (`company_repo_url`), and runs the CLI agent there. The worker creates a
run-scoped token that expires when the run ends; the container fetches its prompt with it and posts
the result, diff and log back through `POST /api/runs/:id/report`. Budgets (global and per
department) are checked before a task starts, and the kill switch stops running tasks.

The CLI tools themselves must exist in the image used by the runner task: extend `Dockerfile.server`
with the CLIs you use (or use a custom command installed in your image). After the first
`terraform apply`, fill the AI provider keys and git token in the runner secret
(`terraform output runner_secret_arn`). The runner image has no AWS permissions of its own; API keys
arrive as environment variables from Secrets Manager and the git token is passed to git through
environment configuration, never on the command line.

AI provider keys are entered in **Settings → AI providers** as in personal mode. They are stored encrypted in Postgres with the vault key.

## Try it on one machine

```sh
docker compose up --build
```

This starts Postgres, the web app and one worker, and serves `http://localhost:3210` with placeholder secrets and no single sign-on. It is for trying server mode, not for real data. To run a real company server on one machine without AWS, follow [SELF-HOST.md](SELF-HOST.md).

## Logs, metrics, rate limits and retention

- **Logs**: every API request writes one JSON line: time, request id (also returned in the
  `x-request-id` header), user id, method, route pattern, status and duration. Request bodies,
  headers, query strings and tokens are never logged, and error messages pass through secret
  redaction. Search them with CloudWatch Logs Insights, for example
  `fields @timestamp, route, status, durationMs | filter status >= 500`.
- **Metrics** (namespace `DevContinuity`, dimension `Service`): `Requests`, `Errors` (5xx),
  `ClientErrors` (4xx), `Duration`; `JobDuration` and `JobFailures` per `JobType`; `QueueDepth` per
  `Queue` (`workitems`, `notifications`, `jobs`) every minute from the worker. They come from the
  logs (CloudWatch Embedded Metric Format), so no agent is needed. Put alarms on `Errors` and
  `QueueDepth` as your operations team prefers.
- **Rate limits**, per minute and stored in the database, so they hold across every copy: sign-in
  routes 120 per IP; requests with missing or wrong credentials 60 per IP; connector uploads 600 per
  token; remote MCP 300 per token or person; the rest of the API 600 per token or person. Signed-in
  callers are never limited by IP, because a whole office can share one IP. Over the limit the API
  answers `429` with `Retry-After`.
- **Retention**: **Settings → Data and retention** (admins). Session transcripts, agent runs, the
  audit trail and notifications can each be kept for a number of days; by default everything is
  kept. The worker applies it every 15 minutes, in batches of at most 200 sessions and 5,000 events
  per statement, so the large `Event` table is never locked for long.
- **Per-person export and delete**: **Settings → People** has *Export data* (a ZIP of everything
  about that person) and *Delete person and data* for each person. See
  [SECURITY-OVERVIEW.md](SECURITY-OVERVIEW.md).

## Backups and restore

See [RUNBOOK.md](RUNBOOK.md) for backup, restore, disaster recovery and secret rotation. In short:
RDS keeps 14 days of point-in-time backups, S3 keeps every version of each office file, and AWS
Backup copies the EFS data folder daily. The in-app backup and restore buttons are personal-mode
features and say so in server mode.

## Costs (rough, eu-west-1)

Two web copies and one worker at 1 vCPU / 2 GB, a Multi-AZ `db.t4g.medium` and the load balancer cost roughly 250–300 USD a month before AI usage and data transfer. Set `db_multi_az = false` and `web_count = 1` for a cheaper trial.

## Known limits of this release

- The Terraform does not yet set the optional people/sign-in variables (admin emails, allowed domains, app-level OIDC, SMTP); add them to the app secret when you need them.
- Live progress of a long job (for example an import) streams from the copy that runs it; the load balancer keeps each browser on one copy (sticky sessions), and a page reload shows the stored progress if the copy changes.
- The runner image must contain the CLI agents you configure, and the runner secret keys must be filled in after the first apply. Server-side runs post results/diffs back for review; merging a code branch in server mode still requires a repository checkout on the server.
- **Upgrading an existing deployment to the KMS key**: a database or file system cannot change its
  key in place. Terraform would replace them, so both carry `prevent_destroy` and the plan stops
  with an error instead. Move the data first (snapshot copy with the new key, then restore; see
  [RUNBOOK.md](RUNBOOK.md#moving-an-existing-deployment-to-the-kms-key)). New deployments need nothing.
