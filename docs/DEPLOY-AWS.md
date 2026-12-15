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

- **People** sign in at the load balancer with your identity provider. The app checks the signature of the `x-amzn-oidc-data` header on every request, so a request that did not pass through your load balancer is refused. Anyone your identity provider lets into the OIDC app can use DevContinuity: limit the app to the right group in the identity provider. Per-person accounts, roles (Admin, Manager, Member, Viewer) and per-person tokens come in a later release.
- **Scripts and agents** (CLI, MCP, hooks) send `Authorization: Bearer <token>`. The token is `DEVCONTINUITY_API_TOKEN` in the app secret (`terraform output app_secret_arn`). Treat it like a password.
- Only the configured host name is served. `/api/health` is open so the load balancer can check the containers; it returns only `ok`, the version and the mode.

## Configuration reference

Server mode is configured with environment variables only. The Terraform sets all of them.

| Variable | Required | Meaning |
| --- | --- | --- |
| `DEVCONTINUITY_MODE` | yes | `server` |
| `DATABASE_URL` | yes | `postgresql://…` connection string |
| `DEVCONTINUITY_PUBLIC_HOST` | yes | Host names to serve, comma-separated (for example `ai.example.com`) |
| `DEVCONTINUITY_API_TOKEN` | yes | Bearer token for API clients; the same for every copy |
| `DEVCONTINUITY_VAULT_KEY` | yes | 32 random bytes, base64 (`openssl rand -base64 32`). Encrypts the AI provider keys stored in the database. Never change it after setup: stored keys could no longer be read |
| `DEVCONTINUITY_ALB_ARN` | on AWS | ARN of the load balancer that signs people in. Without it, only a listed `localhost` is served (docker compose) |
| `DEVCONTINUITY_S3_BUCKET` | no | Keep office files in this bucket (credentials from the AWS default chain, for example the ECS task role). Without it they stay in the data folder |
| `DEVCONTINUITY_S3_PREFIX` | no | Key prefix inside the bucket |
| `DEVCONTINUITY_DATA_DIR` | no | Data folder; `/data` in the image (EFS on AWS) |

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

- People are not yet separate users inside the app: everyone who passes single sign-on acts as the owner.
- Live progress of a long job (for example an import) streams from the copy that runs it; the load balancer keeps each browser on one copy (sticky sessions), and a page reload shows the stored progress if the copy changes.
- Importing agent data from the server's own disk does not apply in server mode; employee machines send their data with the company connector (coming in a later release).
- Encryption uses AWS-managed keys. Customer-managed KMS keys, retention rules and per-department cost dashboards are planned.
