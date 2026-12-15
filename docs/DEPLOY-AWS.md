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
| Database | RDS Postgres 17 | Encrypted, Multi-AZ, 14 days of automated backups, deletion protection, final snapshot |
| Office files | S3 bucket | Private, versioned, encrypted, accessed only through the task role |
| Data folder | EFS | Encrypted, shared by every copy, AWS Backup on (archives, handoffs, knowledge, worktrees) |
| HTTPS and sign-in | Application Load Balancer + ACM | TLS 1.2/1.3, HTTP redirected to HTTPS, OIDC single sign-on (Entra ID, Okta, Google Workspace) |
| Secrets | Secrets Manager | One secret: database URL, API token, vault key. Only ECS can read it |
| Logs | CloudWatch Logs | `/ecs/<name>`, 30 days |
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
| `DEVCONTINUITY_VAULT_KEY` | yes | 32 random bytes, base64 (`openssl rand -base64 32`). Encrypts the AI provider keys and OIDC state cookies. Never change it after setup without re-encrypting (see CHANGELOG/roadmap for the re-encrypt command) |
| `DEVCONTINUITY_ALB_ARN` | on AWS | ARN of the load balancer that signs people in. Without it, people use app-level OIDC or magic links (or listed localhost gets the break-glass cookie for docker compose) |
| `DEVCONTINUITY_ADMIN_EMAILS` | no | Comma-separated emails that become company admins on first sign-in; can always bootstrap an account |
| `DEVCONTINUITY_ALLOWED_DOMAINS` | no | Comma-separated email domains that get an account automatically on first sign-in |
| `DEVCONTINUITY_AUTO_JOIN` | no | `1` lets any email that signs in get an account |
| `DEVCONTINUITY_OIDC_ISSUER` | no | App-level OIDC issuer URL (when not using the ALB) |
| `DEVCONTINUITY_OIDC_CLIENT_ID` | no | App-level OIDC client ID |
| `DEVCONTINUITY_OIDC_CLIENT_SECRET` | no | App-level OIDC client secret |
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

Personal API tokens are created in **Settings → API tokens**; people are managed in **Settings →
People** by company admins. The Terraform does not set the optional sign-in variables yet; add
them to the app secret if you use app-level OIDC, magic links or auto-join domains.

AI provider keys are entered in **Settings → AI providers** as in personal mode. They are stored encrypted in Postgres with the vault key.

## Try it on one machine

```sh
docker compose up --build
```

This starts Postgres, the web app and one worker, and serves `http://localhost:3210` with placeholder secrets and no single sign-on. It is for trying server mode, not for real data.

## Backups and restore

- **Database**: RDS keeps 14 days of automated backups (point-in-time restore) and takes a final snapshot if the database is deleted. To restore, create a new instance from a snapshot or a point in time in the RDS console, put its address in `DATABASE_URL` in the app secret, and restart both services (`aws ecs update-service --force-new-deployment`). The in-app backup and restore buttons are personal-mode features and say so in server mode.
- **Office files**: S3 versioning keeps every earlier version of each file.
- **Data folder**: EFS is backed up daily by AWS Backup.

## Costs (rough, eu-west-1)

Two web copies and one worker at 1 vCPU / 2 GB, a Multi-AZ `db.t4g.medium` and the load balancer cost roughly 250–300 USD a month before AI usage and data transfer. Set `db_multi_az = false` and `web_count = 1` for a cheaper trial.

## Known limits of this release

- The Terraform does not yet set the optional people/sign-in variables (admin emails, allowed domains, app-level OIDC, SMTP); add them to the app secret when you need them.
- Live progress of a long job (for example an import) streams from the copy that runs it; the load balancer keeps each browser on one copy (sticky sessions), and a page reload shows the stored progress if the copy changes.
- Importing agent data from the server's own disk does not apply in server mode; employee machines send their data with the company connector (coming in a later release).
- Encryption uses AWS-managed keys. Customer-managed KMS keys, retention rules and per-department cost dashboards are planned.
