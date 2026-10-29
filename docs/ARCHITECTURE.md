# Architecture and operations

Last verified: 2026-10-28. Ingress, firewall, SSH access paths, and edge rollback: [INGRESS.md](INGRESS.md). against the production VPS. This is an internal operator guide; update the deployment details here if the hosting or network setup changes.

## System map

```mermaid
flowchart LR
  Browser -->|HTTPS| Cloudflare[Cloudflare DNS and proxy]
  Cloudflare --> Tunnel[cloudflared tunnel adsurf-ingress]
  Tunnel --> Caddy[Caddy on VPS]
  Caddy -->|/api/*| API[Fastify API]
  Caddy -->|everything else| Web[Nginx serving React app]
  API --> DB[(PostgreSQL 17)]
  Worker[Node worker] --> DB
  Worker --> Kie[Kie.ai models and tasks]
  Worker --> R2[(Private Cloudflare R2 bucket)]
  API --> R2
  API <-->|checkout, portal, webhooks| Stripe[Stripe]
  API --> Email[Resend]
  API <-->|OAuth| Google[Google]
```

Production runs on one Hetzner VPS with Docker Compose. Caddy terminates HTTPS and routes `/api/*` to the API; other paths go to the static web container. The app containers and PostgreSQL use a private Compose network. PostgreSQL's host port is bound to loopback (`127.0.0.1:54329`), and its data lives in a named Docker volume.

| Area | Implementation | Main files |
| --- | --- | --- |
| Web app | React, TypeScript, Vite; production assets served by Nginx | `apps/web/src`, `Dockerfile`, `deploy/nginx.conf` |
| API and auth | Fastify, Better Auth, Drizzle | `apps/api/src/server.ts`, `apps/api/src/auth.ts` |
| Background work | Node worker claims durable jobs from PostgreSQL and reconciles provider tasks | `apps/api/src/worker.ts` |
| Persistence | PostgreSQL; schema declarations and relations | `apps/api/src/db/schema.ts` |
| Credits | Append-only ledger, reservations, settlements | `apps/api/src/credit-reservations.ts` |
| External media | Private S3-compatible Cloudflare R2 bucket; short-lived signed URLs | `apps/api/src/server.ts`, `apps/api/src/worker.ts` |
| Production deployment | Docker Compose, Caddy, additive schema bootstrap | `docker-compose.yml`, `Caddyfile`, `scripts/ensure-schema.mjs` |

## Request and data flows

### Chat and project planning

The browser sends project chat requests to `POST /api/projects/:id/chat`. The API streams progress and text to the browser and persists the conversation and project context in the project's notebook. Plans are stored as versioned briefs; scenes and their prompts are stored as shots. Projects, assets, jobs, generations, assemblies, billing state, and credit ledger entries are also PostgreSQL records.

Images are uploaded through `POST /api/projects/:id/assets` and stored in the private R2 bucket. The API gives authorized clients short-lived signed URLs for display or download; do not make the bucket public. Project ownership and subscription/plan limits are enforced by the API. UI restrictions are a convenience, not the security boundary.

### Video generation and provider debugging

The current production `KIE_VIDEO_MODEL` is `bytedance/seedance-2-5`. The current product path creates one generation for the complete ad. The worker builds the provider prompt from the saved plan and sends one Kie video task, with generated audio enabled and selected project images as references. This path does not create a separate TTS or sample-audio task. The current production value is runtime configuration; always check the generation's saved `model` and the live `.env` before diagnosing a particular task.

The worker still contains alternate and legacy paths for other models, including separate speech tasks and an assembly job that can generate music or sound effects and use FFmpeg. Their presence in the schema or source does not mean the active Seedance path is using them. For a specific error, inspect the affected generation's model and job type first.

Generation records hold the provider task ID, provider state, progress, reserved credits, provider cost, output key, and any error. A provider task marked successful is only one step. The app must still fetch the provider output, save it to R2, mark the generation complete, and settle the credit reservation. When Kie reports success but the user sees a failure, trace these steps in order:

1. Find the project's `jobs` row and its `generationId`.
2. Check `generations.providerTaskId`, `providerState`, `state`, `errorMessage`, and `outputKey`.
3. Check worker logs around provider polling/callback, output download, and R2 upload.
4. Confirm the R2 object exists through the app's signed-URL route.
5. Check the matching credit-ledger reservation and settlement/refund entries.

Kie callbacks arrive at `POST /api/kie/video-callback`; the worker also reconciles active provider tasks. The health endpoint is `GET /api/health`.

### Credit and billing behavior

`credit_ledger` is the balance source of truth. Entries are append-only and use idempotency keys. Billable actions reserve credits before work starts, then settle from recorded provider usage; unused reservation is returned. Reservations lock the user row so simultaneous actions cannot spend the same balance twice.

Credits are split into buckets:

- Purchased pack credits persist and are consumed first.
- Monthly plan credits expire at their renewal date and are consumed after pack credits.
- A provider overage above the reservation is recorded as a negative pack balance, so it offsets future pack credits.

Stripe Checkout handles subscription and pack purchases; Stripe webhooks update subscription state and grant credits. The API also creates Billing Portal sessions. Upgrades are immediate and prorated. Downgrades are scheduled for the next renewal with no immediate proration; the current plan and its monthly credits remain available until then. The UI should describe customer-visible timing and charges without exposing Stripe implementation details.

### Authentication and secrets

Better Auth sessions and accounts are stored in PostgreSQL. Email/password and configured Google OAuth are supported. Resend delivers password-reset mail. The Kie API key can come from environment configuration or the admin integration settings. Stripe's active API key is encrypted in `admin_secrets` under `stripe-live-secret-key`; the API loads it at startup and uses it ahead of `STRIPE_SECRET_KEY`. Updating that Admin Settings key validates access to an AdSurf live price and hot-swaps the Stripe client. Both `sk_live_` and `rk_live_` keys are accepted. Keep Stripe price IDs and the webhook signing secret in the production `.env`; do not copy values from `.env` into docs, logs, commits, or support messages. The server `.env` is not part of source deployment.

Stripe does not convert an unrestricted `sk_live_` key into a restricted key through its API. Create a new restricted key in the Stripe Dashboard, then paste it into Admin Settings; the app validates it and switches over immediately. The app's runtime calls require these resources: **Write** for Customers, Checkout Sessions, Payment Intents, Subscriptions, Subscription Schedules, Billing Portal, and Invoices; **Read** for Prices, Invoice Payments, Setup Intents, and Charges. Write permission includes read permission. Product and Price writes plus Webhook Endpoint writes were needed only for the initial catalog setup and should remain disabled for the runtime key. Stripe requires dashboard verification when creating a restricted key; after confirming the replacement works, expire the unrestricted key in the Dashboard.

#### Admin-managed secrets at rest (added 2026-10-26)

Stripe keys and analytics IDs are stored in the `admin_secrets` Postgres table, AES-256-GCM
encrypted with a key derived from BETTER_AUTH_SECRET
(sha256("adsurf-admin-secrets:v1\0" + BETTER_AUTH_SECRET); apps/api/src/admin-secrets.ts).
`getManagedSecret` falls back to same-named env vars and caches for 5s.

Operational consequences:
- Rotating BETTER_AUTH_SECRET makes every admin_secrets row unreadable until all rows
  are re-encrypted with the new secret (procedure: docs/RELEASE-RUNBOOK.md section 8).
- The API builds the live Stripe client ONCE at process boot from the DB-managed live
  key; the env STRIPE_SECRET_KEY fallback is empty. After re-encrypting, restart the API
  or billing endpoints return 503 (billingContext null) even though the data is fixed.

### Stripe live setup (2026-10-25)

- Production uses the AdSurf ライト, スタンダード, and プロ monthly prices plus the three credit packs. Their live price IDs are stored in `.env`; no publishable key is needed because checkout is hosted by Stripe.
- The live webhook is `https://adsurf.store/api/billing/webhook` and receives checkout completion, payment intent success, invoice paid, and invoice payment failure events.
- The old `Adsurf monthly access` product is inactive and its two old prices are archived. Three active subscriptions remain attached to the former USD 19.99 monthly price. They were not canceled; an inactive Price cannot be used for new purchases, but these existing subscriptions may continue renewing until canceled. None are linked to current AdSurf billing records. Do not cancel them without checking with the operator.
- `scripts/stripe-live-cutover.mjs` creates the live products, prices, and webhook using the encrypted full live key in Admin Settings. Its JSON output contains the webhook signing secret: redirect it to a private mode-600 temporary file and immediately apply it with `scripts/apply-stripe-live-config.mjs`, which updates `.env` and removes the temporary file. Do not print or commit that JSON.

## Production SSH and deployment

### Why SSH to the public domain failed

`adsurf.store` is behind Cloudflare's DNS proxy. Its public DNS answers are Cloudflare edge addresses, which serve the website but do not forward ordinary SSH on port 22 to the VPS. Running `ssh root@adsurf.store` without an SSH host override can therefore fail before key authentication with `No route to host`.

The production VPS currently resolves to `adsurf-server` at **62.238.29.82**. The deploy key already on the operator machine is `~/.ssh/adsurf_deploy`. The working local SSH configuration is:

```sshconfig
Host adsurf.store
  HostName 62.238.29.82
  User root
  IdentityFile ~/.ssh/adsurf_deploy
  IdentitiesOnly yes
  ServerAliveInterval 30
  ServerAliveCountMax 3
```

Keep `~/.ssh/config` mode `600`, and retain normal host-key checking. With this entry, `ssh root@adsurf.store` connects directly to the VPS while browser traffic continues to use Cloudflare. Without the config, use `ssh -i ~/.ssh/adsurf_deploy -o IdentitiesOnly=yes root@62.238.29.82`. If the VPS IP changes, verify the replacement in Hetzner, update the SSH config and this page, and confirm the saved host key before deploying.

### Deployment procedure

`/opt/adsurf-business` on the VPS is a deployment copy, not a Git checkout. Sync source from the local repo; do not rely on `git pull` there. Preserve the production `.env`, and do not delete Compose volumes.

```sh
rsync -av \
  --exclude='.env*' \
  --exclude='.git/' \
  --exclude='node_modules/' \
  --exclude='dist/' \
  --exclude='*.tsbuildinfo' \
  --exclude='.DS_Store' \
  ./ root@adsurf.store:/opt/adsurf-business/

ssh root@adsurf.store \
  'cd /opt/adsurf-business && docker compose up -d --build'
```

Compose runs `db-migrate` after PostgreSQL is healthy and before the API and worker start. `scripts/ensure-schema.mjs` is the idempotent additive production schema bootstrap. Review schema changes before deploying; never use `docker compose down -v` on production.

### Deployment checks and diagnostics

```sh
ssh root@adsurf.store \
  'cd /opt/adsurf-business && docker compose ps -a'
curl -fsS https://adsurf.store/api/health
curl -fsSI https://adsurf.store/
```

The migration container should show `Exited (0)` and API, worker, web, Caddy, and database should be running. If a service is unhealthy or missing, inspect only the relevant logs:

```sh
ssh root@adsurf.store \
  'cd /opt/adsurf-business && docker compose logs --tail=100 api worker db-migrate'
```

The PostgreSQL backup script is `deploy/backup-postgres.sh`. It creates a custom-format dump, restores it into a disposable database to verify it, then uploads it to R2. The systemd timer runs daily at 03:17 UTC. Check the service and timer on the VPS if backup status is in question.

## Configuration source of truth

- `.env.example` documents variable names for development; it is not the production configuration.
- Production values live in `/opt/adsurf-business/.env` on the VPS. Query only the specific non-secret setting needed; never print or copy the whole file.
- `KIE_VIDEO_MODEL` observed in production on 2026-10-25: `bytedance/seedance-2-5`.
- Price IDs, Stripe secrets, Google OAuth secrets, R2 credentials, and API keys remain in secret configuration and must not be written here.
- The production container images are built on the VPS from the synced source. The VPS directory has no Git metadata, so the local repository and a successful build are the source used for deployment.

## Related docs

- [Video generation behavior](VIDEO_GENERATION_GUIDELINES.md)
- [Product requirements](PRD.md)
