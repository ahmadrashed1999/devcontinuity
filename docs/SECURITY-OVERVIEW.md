# DevContinuity security overview

For security and compliance reviewers at companies that run DevContinuity in server mode. It
describes the server as shipped in this repository with the Terraform in
[`infra/aws`](../infra/aws). Operational details are in [DEPLOY-AWS.md](DEPLOY-AWS.md) and
[RUNBOOK.md](RUNBOOK.md).

## In one paragraph

DevContinuity keeps a searchable record of the work that AI coding agents (Claude Code, Codex,
Cursor and others) do for your employees, and runs an optional organization of AI agents next to
your people. Each company runs **its own instance in its own AWS account**: there is no shared
DevContinuity cloud, and the vendor has no access to the instance or its data. Data leaves that
account only for the AI providers your admins choose to configure.

## Data flows

```
Employee machine                       Your AWS account                         Your chosen AI providers
-----------------                      -----------------------------------      ------------------------
AI agent transcripts --(connector, -->  Load balancer (TLS, sign-in)            Anthropic, OpenAI, Google,
  HTTPS, personal token)                  |                                     OpenRouter, DeepSeek, an
                                        Web + worker (ECS Fargate) ---------->  OpenAI-compatible endpoint,
Browser ------------(HTTPS, SSO) -----> Postgres (RDS), S3, EFS                 or a local model (Ollama,
                                        Secrets Manager, CloudWatch Logs        LM Studio): only when an
                                                                                admin configures one
```

1. **Employee machines to the server.** The company connector sends agent activity to the server
   over HTTPS with the person's own connector token. Nothing is sent until the person runs
   `devcontinuity connect`. Nothing else on the machine is read or sent.
2. **Browsers to the server.** HTTPS only (TLS 1.2 or 1.3 at the load balancer), with single
   sign-on.
3. **Server to AI providers.** Only for features that call a model (Ask, summaries, analysis, the
   AI organization), only to providers an admin added, with the API keys the company supplies.
   Provider calls are recorded with their cost in the usage table.
4. **Server to Slack, Teams or email.** Only when an admin or a person turns notifications on.
   Webhook hosts are restricted to Slack and Microsoft endpoints.

## What leaves employee machines

- **Full mode** (default): the agent's prompts, answers, tool calls and results, file paths and
  commands, as the agent recorded them.
- **Summaries mode** (per person, or forced company-wide in **Settings → Connector**): metadata,
  counts and a short summary per step, never the full prompt, answer or tool output. A company
  setting can only make capture stricter; a person can always choose summaries.
- **Private folders**: projects matching a private pattern (`--private "**/secret/**"`, or the
  company policy) are never sent.
- **Secrets are redacted before sending** in both modes: API keys, tokens, passwords, private keys
  and connection strings are replaced by markers on the machine.
- Source code is not uploaded as files. Code appears only where the agent itself quoted it in the
  transcript (full mode).

## Encryption

- **In transit**: TLS at the load balancer; TLS to RDS (`sslmode=require`); TLS for EFS mounts; HTTPS
  to AI providers and webhooks.
- **At rest**: one customer-managed AWS KMS key, owned by your account, with yearly automatic
  rotation, encrypts the database and its backups, the S3 bucket (SSE-KMS), the EFS file system, both
  Secrets Manager secrets and the CloudWatch log group. Every use of the key is in CloudTrail.
  Disabling the key makes all of this unreadable.
- **Application vault**: AI provider keys, webhook URLs and sign-in state are also encrypted by
  the application (AES-256-GCM) with a vault key held in Secrets Manager. They are never shown again
  after being saved and never logged. The vault key can be rotated with `npm run vault:rekey`.
- **Tokens and sessions** are stored only as SHA-256 hashes.

## Access control

- **Sign-in**: your identity provider through OIDC (Microsoft Entra ID, Okta, Google Workspace) at
  the load balancer or in the app, or one-time email links. Only verified emails are accepted. You
  control who may join: listed admins, allowed email domains, or invitations only.
- **Roles per department**: Viewer, Member, Manager, Admin. One permission table covers every
  API route; a route without a declared permission is refused.
- **Who sees transcripts**: people see their own sessions; a department manager also sees the
  sessions of that department's people; company-wide managers and admins see all. This applies to
  the pages, search, Ask and the MCP tools alike.
- **API tokens**: personal, revocable, optionally expiring, shown once. A break-glass admin token
  exists for emergencies; its use is audited and it can be rotated (see the runbook).
- **Least privilege in AWS**: the app's task role can reach only its own bucket, its file system and
  its own runner tasks. Isolated agent runs get a task role with no AWS permissions and a token
  valid only for that run. The database and file system accept connections only from the app.
- **Abuse limits**: per-minute rate limits per IP before sign-in and per token or person after,
  shared by every copy of the server.

## Audit

Every change made through the API is recorded with who did it (person, token or break-glass),
what, on which object and when. The audit trail has no edit or delete function in the product.
Sign-ins, token creation and revocation, people changes, data exports and deletions, retention
changes and budget alerts are all recorded. Admins and managers can read it on the **Audit** page.

## Retention and deletion

- **Retention** is set by an admin in **Settings → Data and retention**, separately for session
  transcripts, agent runs, the audit trail and notifications. By default everything is kept. Older
  data is removed automatically every 15 minutes.
- **Per-person export**: an admin can download a ZIP of everything about one person: profile,
  memberships, token and sign-in metadata, their sessions with every event, their Ask threads,
  inbox, assigned work and their audit trail.
- **Per-person delete**: an admin can delete a person and their data: account, sign-ins, tokens,
  sessions and events, Ask threads and inbox. Shared organization work stays but is unassigned. A
  record of the deletion, without their email, is always kept. Existing audit entries of that
  person's own actions are kept as they were, as an audit trail requires.
- **Backups** keep deleted data until they expire: 14 days for the database (RDS) and as configured
  in AWS Backup for the file system. Old S3 object versions are kept until a lifecycle rule removes
  them.
- **Logs** never contain request bodies, transcripts or tokens. They are kept 30 days by default.

## Sub-processors

DevContinuity itself has no sub-processors: the vendor does not host, receive or process your
data. The only third parties are the ones **you** choose and configure:

| Third party | When | What it receives |
| --- | --- | --- |
| AWS | Always (your account) | Everything, encrypted with your key |
| AI providers you add (Anthropic, OpenAI, Google, OpenRouter, DeepSeek, any OpenAI-compatible endpoint) | When a feature calls a model | The prompt for that feature, which can include transcript excerpts. Use a local model (Ollama, LM Studio) to keep this inside your network |
| Your identity provider | At sign-in | The sign-in request |
| Slack, Microsoft Teams, your SMTP server | When notifications are on | Notification title, short text and a link |

The coding agents your employees use (Claude Code, Codex, Cursor and others) talk to their own
providers under the employees' own accounts. DevContinuity does not change that traffic.

## Security of the software

- Input is validated at every API boundary. Text from files, transcripts and models is treated
  as data, never as instructions. Prompts are never passed on command lines. Project-folder tools
  are disabled on the server.
- Tests, typecheck, lint and build run in CI on every change; the Postgres test suite runs before each release.
- The container runs as a non-root user; images are scanned on push to ECR.

Report a vulnerability as described in [SECURITY.md](../SECURITY.md).
