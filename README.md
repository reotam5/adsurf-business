# AdSurf

AdSurf is a node-based AI media generation platform. Users connect generation nodes (image, video, voice, text, upload) on a canvas to build media workflows, run them with their choice of AI models, and share workflows with others. Creators earn incentives when someone recreates their shared workflow. Access is subscription-only.

Live at https://adsurf.store in English and Japanese.

## Stack

Monorepo (npm workspaces):

- **apps/web** — React 19 + TypeScript + Vite. Canvas built on @xyflow/react, Radix UI primitives, Tailwind CSS 4, TanStack Router, react-i18next (EN/JA).
- **apps/api** — Fastify 5 API and background worker in TypeScript. Better Auth (Google OAuth and email), Drizzle ORM on PostgreSQL 17, and an MCP server so AI clients can use the platform.
- **packages/opencut-core** — video-editing core (WASM) behind the video editor.
- Stripe for subscriptions and credit packs (USD), a private Cloudflare R2 bucket with short-lived signed URLs for media, Resend for transactional email.

Generation models are configured server-side. Node ports, parameters and output types derive from each model's declared capabilities, so the canvas never branches on a specific model ID and adding a model is a config change, not a UI change.

## Local development

1. Copy `.env.example` to `.env` and fill in the credentials (Google OAuth, Stripe test keys, database password). The untracked `.env` holds secrets and must never be committed.
2. Start PostgreSQL with `docker compose up -d db`.
3. Apply the Drizzle schema with `npm run db:push`.
4. Start everything with hot reload: `npm run dev`. The web app listens on http://localhost:5173 and proxies `/api` to the API on port 3100.

To run generations locally, also build and start the durable job worker: `npm run build && npm run worker -w @adsurf/api`.

Local runs the same stack as production; only env values differ. Paid AI generation is disabled in local development.

## Production

Production runs as Docker Compose services on a Hetzner VPS behind a Cloudflare Tunnel. Caddy routes `/api/*` to the API and everything else to the static web app. PostgreSQL is private to the Compose network (host port bound to loopback for administration), and a `db-migrate` service applies additive schema changes before the API and worker start.

Deploys: merging a PR into `main` triggers the GitHub Actions deploy. Every change lands through an issue on the AdSurf Tasks board and a bot-authored PR reviewed and merged by the repo owner. See [workflow.md](workflow.md).

## Billing

Monthly subscription plans (Starter, Pro, Max) and one-time credit packs, billed in USD through Stripe Checkout and the Billing Portal with signed webhooks. Generation spend is tracked in an append-only credit ledger with idempotent reservations, settled against provider-reported usage.
