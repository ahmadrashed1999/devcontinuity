# Host DevContinuity for your company (any server)

This runs the company edition on **one Linux server**: any cloud VM (AWS EC2, Azure, Google Cloud,
DigitalOcean, Hetzner…) or a machine in your office. It uses Docker and gets an HTTPS certificate
by itself. For a larger AWS setup (load balancer sign-in, several copies, managed database), use
[DEPLOY-AWS.md](DEPLOY-AWS.md) instead.

## What you need

- A Linux server with **2 CPUs, 4 GB memory and 40 GB disk** to start (Ubuntu 24.04 works well).
- **Docker** with the compose plugin: `curl -fsSL https://get.docker.com | sh`.
- **Node.js 20 or newer**, only to run the one-time settings script (or write `.env` by hand).
- A **DNS name** pointing at the server, for example `ai.yourcompany.com`, and ports **80 and 443**
  open to your people (or to your VPN).
- A way for people to sign in: an **SMTP account** for email sign-in links, or **single sign-on**
  with OpenID Connect (Microsoft Entra ID, Okta, Google Workspace, Keycloak…).

## Install (10 minutes)

```sh
git clone https://github.com/ahmadrashed1999/devcontinuity.git
cd devcontinuity
node scripts/server-env.mjs --domain ai.yourcompany.com --admin you@yourcompany.com
```

The script writes `.env` with strong random secrets. Open it and fill in **one** sign-in block:

- **Email sign-in links:** `DEVCONTINUITY_SMTP_HOST`, `_PORT`, `_USER`, `_PASS`, `_FROM`.
- **Single sign-on:** `DEVCONTINUITY_OIDC_ISSUER`, `_CLIENT_ID`, `_CLIENT_SECRET`. Register
  `https://ai.yourcompany.com/api/auth/oidc/callback` as the redirect URI. For Entra ID, use the
  single-tenant issuer `https://login.microsoftonline.com/<tenant-id>/v2.0` and set
  `DEVCONTINUITY_OIDC_EMAIL_TRUSTED=1`.

Optional: `DEVCONTINUITY_ALLOWED_DOMAINS=yourcompany.com` lets everyone with a company email in
without an invite.

Then start it:

```sh
docker compose -f docker-compose.prod.yml up -d --build
```

Open `https://ai.yourcompany.com` and sign in with the admin email. The **Setup** page walks you
through the rest: company name, AI providers, an organization template and inviting people.

**Keep `.env` safe and backed up.** It holds the vault key that encrypts the stored AI provider
keys; without it those keys cannot be read.

## Connect people's computers

Each person, once:

1. Signs in and opens **Settings → API tokens**, then creates a token of kind **Connector**.
   The home page has a button for this.
2. On their computer runs:

   ```sh
   npm install -g github:ahmadrashed1999/devcontinuity
   devcontinuity connect --server https://ai.yourcompany.com
   ```

   and pastes the token. Their Claude Code, Codex, Cursor, Gemini CLI and other agents now send
   their work to the company server. `--summaries` sends summaries only; `--private "<pattern>"`
   keeps matching projects on the computer.

People see only their own agent sessions; managers also see their department's; admins see all.

## Day-to-day

| Task | Command (in the `devcontinuity` folder) |
| --- | --- |
| See status | `docker compose -f docker-compose.prod.yml ps` |
| Read logs | `docker compose -f docker-compose.prod.yml logs -f web worker` |
| Restart after editing `.env` | `docker compose -f docker-compose.prod.yml up -d` |
| Update to the latest version | `git pull && docker compose -f docker-compose.prod.yml up -d --build` |
| Back up the database | `docker compose -f docker-compose.prod.yml exec -T db pg_dump -U devcontinuity -Fc devcontinuity > backup-$(date +%F).dump` |
| Restore a backup | `docker compose -f docker-compose.prod.yml exec -T db pg_restore -U devcontinuity -d devcontinuity --clean < backup.dump` |

Database changes are applied automatically when the web service starts. Back up the database and
`.env` daily, and keep a copy off the server. The `data` volume holds the Virtual Office files.

## Security notes

- Only the host name in `.env` is served, always over HTTPS. The web app is not exposed directly;
  Caddy is the only service with open ports.
- `DEVCONTINUITY_API_TOKEN` is a break-glass admin token for emergencies. Treat it as a password.
- Sign-in sessions last 30 days; signing out ends them. Admins can disable people in
  **Settings → People**, and export or delete a person's data there.
- More detail: [SECURITY-OVERVIEW.md](SECURITY-OVERVIEW.md) and [RUNBOOK.md](RUNBOOK.md).

## Troubleshooting

- **"Unknown host name"**: the address in the browser is not `DEVCONTINUITY_DOMAIN`.
- **No certificate**: the DNS name must point at this server, with ports 80 and 443 open, before
  the first start. `docker compose -f docker-compose.prod.yml logs caddy` shows the reason.
- **No sign-in email arrives**: check the SMTP lines, then `logs web`. The person must be invited,
  be listed in `DEVCONTINUITY_ADMIN_EMAILS`, or have an email in `DEVCONTINUITY_ALLOWED_DOMAINS`.
- **"Ask an admin to invite you"**: an admin adds the person in **Settings → People** or by CSV in
  **Setup**.
