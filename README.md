# AdSurf Business

日本の店舗・中小事業者向けのAI動画広告制作SaaS。 A shop's info, product URL/photos and website become AI-generated video ads.

- **Production:** https://adsurf.store (chat-led creation flow, live Stripe billing)
- **Staging:** https://dev.adsurf.store (basic-auth gated; separate database, R2 bucket and Stripe *test* keys)
- **Project tracking:** Linear workspace `adsurf`, project [AdSurf](https://linear.app/adsurf/project/adsurf-974a0ade93dc)

## Branches

| Branch | Purpose |
| --- | --- |
| `main` | Production source. Deploys to adsurf.store only after the explicit production go-ahead (see deploy docs). |
| `revamp/node-integration` | Active rebuild: Node Studio, a node-workflow canvas + workflow marketplace. Deployed to staging only. |

## Repository layout

```
apps/
  web/   React 19 + TypeScript + Vite front end (studio canvas in src/editor/, pages in src/pages/)
  api/   Fastify API + worker
    src/node-studio/    workflow engine: catalog, capabilities, execution, providers, assets, compose
    src/node-billing/   studio billing: quotes, ledger, Stripe, marketplace purchases, creator earnings
    src/db/             Drizzle schema (schema.ts legacy/prod, node-studio-schema.ts, node-billing-schema.ts)
deploy/  compose overrides, nginx, backup, image retention
docs/    architecture, PRD, runbooks
scripts/ schema bootstrap (ensure-schema.mjs, ensure-studio-schema.mjs), Stripe setup, retention
workflow-reference/  prompt/reference notes for character/prop workflows
```

## Stack

- Web: React 19, TypeScript, Vite, Tailwind CSS 4, Radix UI, React Flow (studio canvas)
- API and worker: Fastify, Better Auth, Drizzle ORM, PostgreSQL 17
- Payments: Stripe Checkout / Billing Portal / signed webhooks (live in prod, test mode on staging)
- AI: Kie.ai provider adapter (image, video, voice, sfx, BGM, LLM chat); local ffmpeg composition
- Assets: private Cloudflare R2 bucket, short-lived signed URLs
- Email: Resend. Infra: one Hetzner VPS, Docker Compose, Caddy, Cloudflare (DNS proxy + Access for SSH)

## Local development

1. Copy `.env.example` to `.env` and fill the provider credentials (never commit `.env`).
2. Start PostgreSQL with `docker compose up -d db`.
3. Apply the Drizzle schema with `npm run db:push`.
4. Start API and web with `npm run dev` (API on :3100, web on :5173 proxying `/api`).
5. Start the durable job worker separately with `npm run build && npm run worker -w @adsurf/api`.

## Documentation

- [Architecture and operations](docs/ARCHITECTURE.md) — production topology, access, data flows, troubleshooting
- Node Studio (staging rebuild):
  - [Architecture](docs/node-studio/architecture.md) — canvas graph, capability contract, provider boundary, execution, billing
  - [Extending nodes, models and providers](docs/node-studio/extending.md)
  - [Staging deploy runbook](docs/node-studio/deploy-staging.md)
  - [Rebuild coordination contract](docs/node-studio/coordination.md)
- [Product requirements](docs/PRD.md) — product intent and history
- [Video generation behavior](docs/VIDEO_GENERATION_GUIDELINES.md) — production generation path
- [DEV image retention](docs/DEV-IMAGE-RETENTION.md) — staging disk policy
- The canonical production release runbook is `docs/RELEASE-RUNBOOK.md` on `main`.

## House rules

- No secrets, personal addresses or credentials in the repo. `.env` files are never committed.
- No paid provider calls for testing without the owner's approval; staging AI spend is gated separately.
- No production deploy without the owner's explicit go-ahead after staging verification.
