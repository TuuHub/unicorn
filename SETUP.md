# Setting Up and Operating unicorn

unicorn adopts in two stages. Install the local CLI to work across Moodle, Ed Discussion, and OnTrack in under a minute; add the cloud memory layer when you want hourly change tracking, cross-device plans, bounded agent memory, remote MCP widgets, and the Pearl & Ink `/panel`.

![Deployment stages and security boundaries](docs/diagrams/deployment-and-trust.svg)

## Prerequisites

- **Local CLI:** Node 22.19+ (or Bun).
- **Self-deployed Cloudflare Worker:** A free Cloudflare account and Node 22.19+. You need zero AI API keys; your own AI agent supplies the model.
- **Hosted multi-tenant server:** Node 22.19+ (for built-in `node:sqlite` with FTS5) or Docker, plus a domain with HTTPS.

## Stage 1: Local CLI (zero cloud)

Install the package and sign in to the sources you use:

```bash
npm install -g unicorn
unicorn auth
```

`unicorn auth` walks through whichever campus sources you select using the exported sign-in flows from `moodle-cli/core`, `edstem-cli/core`, and `ontrack/core` (browser cookie import, Okta SSO, or API token). Credentials stay on your machine.

Verify your derived Units and upcoming deadlines:

```bash
unicorn units
unicorn due --days 14
```

Generate the local agent skill so Claude Code, Codex, or Cursor can run `unicorn` through the shell:

```bash
unicorn skills generate
```

Every live source Operation (including `unicorn submit` and `unicorn download`) executes on your machine against your campus platforms with no Cloudflare deployment required.

## Stage 2A: Self-deployed Cloudflare Worker

Deploy your personal memory layer onto your free Cloudflare account straight from the installed npm package (no `git clone` required):

```bash
unicorn setup
```

*(Working from a source checkout? Run `npm run setup`, which executes the same linear installer.)*

The installer runs nine deterministic steps:

1. Verifies Node 22.19+.
2. Runs `wrangler login` with inherited terminal stdio so browser OAuth completes untouched.
3. Creates (or reuses) the `unicorn` D1 database and records `database_id`.
4. Applies SQLite migrations.
5. Generates separate random `ADMIN_TOKEN` and `MCP_TOKEN` secrets and stores them via `wrangler secret put`.
6. Captures your local timezone (`settings.timezone`) so 07:00 digests and weekly plans match your local calendar.
7. Prompts for the sources you want the Worker to ingest (Ed, Moodle, OnTrack, Canvas, Gmail) and pushes or stores their credentials.
8. Deploys the Worker with `global_fetch_strictly_public` enabled.
9. Starts the hourly Durable Object scheduler (`POST /schedule`) and links your local CLI to the Worker's `/mcp` endpoint.

Secrets enter through Wrangler or encrypted D1 forms only; the Worker holds no Cloudflare API token and never mutates its own Secrets.

### Notes for coding agents running setup

Follow three rules if a user asks you to deploy unicorn:

1. Run `unicorn setup` (or `npm run setup` in a checkout) and let child processes own interactive prompts; never script around the browser OAuth flow.
2. Answer source prompts using only what the user provided. Decline unconfigured sources so the user can add them later in `/settings` or with `unicorn auth push`.
3. Never print, log, or write tokens, cookies, or `ADMIN_TOKEN` into repository files.

### Connecting AI clients

Open `https://<your-worker>/panel/connect` after signing in to copy client-specific instructions:

- **Claude (web, desktop, mobile), ChatGPT (Plus/Pro/Team), Cowork:** Add `https://<your-worker>/mcp` as a custom connector. The Worker acts as an OAuth 2.1 authorization server (supporting both DCR and CIMD); approve consent by signing in once with `ADMIN_TOKEN` or email. *(ChatGPT Free does not support custom connectors; Claude Free does.)*
- **Claude Code / Cursor / local MCP clients:** Point the client at `https://<your-worker>/mcp` with `Authorization: Bearer <MCP_TOKEN>` (or use the local `unicorn` CLI + `SKILL.md`, which reaches `/mcp` for kernel commands).
- **Operator / Admin MCP (self-deployed only):** Connect to `https://<your-worker>/mcp/admin` with `Authorization: Bearer <ADMIN_TOKEN>` to define custom SQL tools, install Tier-1 manifests, or link cross-source course exceptions.

### Optional: "Continue with email" via Cloudflare Access

Self-deployers can replace typing `ADMIN_TOKEN` with free Cloudflare Access one-time email codes:

1. Open `/panel/deployment` and select the **Continue with email** card.
2. Enter your Cloudflare account email and paste a one-time Cloudflare API token created from the card's prefilled link (`Access: Apps and Policies` Edit, `Access: Organizations` Edit, `Account Settings` Read).
3. The Worker creates or updates an Access application scoped to `/login/access` alone for that single email and discards the API token without storing it.

`/mcp` and OAuth endpoints stay untouched by Access, and `ADMIN_TOKEN` remains available as fallback.

### Optional: Unattended Moodle and OnTrack sign-in

Two ways keep session-based campus sources signed in on the Worker:

- **Push from your laptop (default):** Run `unicorn auth push` (or `npm run moodle:push`) after signing in on your machine. Your Okta password and TOTP secret stay on your device; the Worker keep-alives Moodle on every hourly tick.
- **Worker-side Okta IdP sign-in (opt-in):** For schools that support standard TOTP (such as Google Authenticator base32 secrets; push-only Okta Verify resists unattended login), configure `OKTA_USERNAME`, `OKTA_PASSWORD`, and `OKTA_TOTP_SECRET` via `wrangler secret put` or `/settings`. Put a passkey or hardware key on your Cloudflare account first. Sign-in runs in an isolated alarm step, reuses one Okta session for both Moodle and OnTrack, caps at 6 attempts per day, and halts on a rejected credential fingerprint (`SHA-256`) until you update the secret so your university account avoids lockouts.

### Tier-1 declarative manifests and Gmail

- **Custom JSON / RSS / MCP manifests:** Provision credentials inside the dedicated `PLUGIN_SECRET_*` namespace so manifests can never access operator or campus secrets:
  ```bash
  npx wrangler secret put PLUGIN_SECRET_MYFEED
  ```
  Reference it in the manifest as `{ "auth": { "type": "bearer", "binding": "PLUGIN_SECRET_MYFEED" } }`.
- **Gmail preset:** Configure your own Google Cloud OAuth client (`PLUGIN_SECRET_GOOGLE_CLIENT_ID` and `PLUGIN_SECRET_GOOGLE_CLIENT_SECRET`), enable the Gmail preset in `/settings`, complete the one-time OAuth consent, and review the university domain and sender allowlist.

### Upgrading a self-deployed Worker

Apply migrations **before** deploying new Worker code so the hourly scheduler never queries a table that does not yet exist:

```bash
unicorn upgrade
# or inside a source checkout:
npm run upgrade   # wrangler d1 migrations apply unicorn --remote && wrangler deploy
```

The Durable Object scheduler alarm survives code redeploys untouched.

## Stage 2B: Hosted multi-tenant server

Operators can host one Node instance for multiple students from the exact same codebase. Each student gets an isolated SQLite file (`tenants/<id>.sqlite`), per-tenant encryption keys derived via `HMAC(UNICORN_SECRET, tenant)`, pop-up OAuth sign-in, and rotatable personal access tokens (`uni_<tenant>_<mac>`).

### Run with Docker and Caddy

```bash
git clone https://github.com/TuuHub/unicorn && cd unicorn/deploy
cat > .env <<EOT
UNICORN_DOMAIN=unicorn.example.com
UNICORN_SECRET=$(openssl rand -base64 48)
UNICORN_OPERATOR="Your Name"
UNICORN_SIGNUP=invite          # open | invite | closed
UNICORN_SIGNUP_CODE=$(openssl rand -hex 12)
EOT
docker compose up -d
```

Caddy provisions TLS and enforces `__Host-` / `Secure` session cookies. Persistent data lives in the `unicorn-data` volume (`control.sqlite` + `tenants/<id>.sqlite`). Back up that volume and `.env` together.

### Run on bare Node 22.19+

```bash
npm ci
npm run server:build
UNICORN_PUBLIC_URL=https://unicorn.example.com \
UNICORN_SECRET="$(openssl rand -base64 48)" \
UNICORN_DATA_DIR=/var/lib/unicorn \
UNICORN_TRUST_PROXY=1 \
node dist/server.mjs
```

Place any TLS-terminating reverse proxy in front of port `8787`. Hosted students can push local sessions with `unicorn auth push --hosted https://unicorn.example.com --token <pat>`.

## Operational hygiene and recovery

### Key rotation warning

On self-deployed Workers, `ADMIN_TOKEN` derives the HKDF-SHA256 key that encrypts credentials pasted into `/settings`. On hosted servers, `UNICORN_SECRET` derives every tenant's encryption key and personal access token.

- Rotating `ADMIN_TOKEN` makes every D1-stored source credential undecryptable; each card in `/settings` reports `needsReentry: true` until re-entered (Worker Secrets set via `wrangler secret put` remain unaffected and always take precedence).
- Rotating `UNICORN_SECRET` invalidates every hosted student's stored source credentials and personal access tokens. Never rotate it on an automated timer without planning re-entry.

### Health checks, backups, and troubleshooting

- **Readiness probe:** `GET https://<your-worker>/health` checks D1 connectivity and scheduler alarm state.
- **Sync diagnostics:** Open `/panel/activity` or run `unicorn status` to view per-source timestamps and readable error codes (`timeout`, `unauthorized`, `http_<status>`).
- **Backup and export:** Download memory, plans, briefs, and recent activity as JSON from `/panel/export`, or export the raw D1 database with `wrangler d1 export unicorn --remote --output backup.sql`.
- **Restore from backup:** Restore a D1 export into a fresh database to avoid colliding with active migration state.
- **Revoke a connected app:** Remove any OAuth grant from `/panel/connect` (self-deployed and hosted) or rotate your personal access token from `/panel/account` (hosted).
- **Blocked Okta sign-in:** If an invalid password or TOTP code triggers a fingerprint block, check `/settings` for the error kind (`credentials_rejected`, `passcode_rejected`, `mfa_unsupported`), update the secret to change the credential fingerprint, and trigger a manual sync.
