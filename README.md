# AdSurf Business

日本の店舗・中小事業者向けAI動画広告制作SaaS。ユーザー情報をもとに日本語で広告を企画し、Seedance 2.5で音声付きの動画を一本生成します。

## Stack

- Web: React 19, TypeScript, Vite, Tailwind CSS 4, Radix UI primitives, Lucide
- API and worker: Fastify, Better Auth, Drizzle ORM, PostgreSQL
- Payments: Stripe Checkout, Billing Portal, signed webhooks, recurring and one-time prices
- AI: Kie.ai adapter. Text planning defaults to DeepSeek V4.1 Flash; video generation defaults to Seedance 2.5 Draft at 480p. Seedance generates the video and its audio in one request. Users can choose 480p Draft, 720p, or 1080p.
- Assets: private Cloudflare R2 bucket with short-lived signed URLs
- Email: Resend
- Production: Docker Compose on the existing Hetzner VPS, Caddy-managed HTTPS

## Local development

1. Copy `.env.example` to `.env` and fill the provider credentials.
2. Start PostgreSQL with `docker compose up -d db`.
3. Apply the Drizzle schema with `npm run db:push`.
4. Start API and web with `npm run dev`; the web app listens on port 5173 and proxies `/api` to port 3100.
5. Start the durable job worker separately with `npm run build && npm run worker -w @adsurf/api`.

The ignored local `.env` holds secrets and should never be committed. `DATABASE_URL`, `BETTER_AUTH_SECRET`, and a local PostgreSQL password can be generated for development.

## Production

`docker compose up -d --build` runs PostgreSQL, API, worker, static web app, and Caddy. The database is private to the Docker network and bound to loopback for local administration. The `db-migrate` service applies additive production schema changes before the API and worker start. Configure the public hostname, SMTP sender, Google OAuth callback, Kie.ai API key, R2 bucket credentials, and Stripe live-mode keys and webhook before accepting customer payments.

The VPS browser IDE is available at `https://adsurf.store/vscode/`; see [browser IDE operations](docs/BROWSER_IDE.md) for access and maintenance details.

Stripe catalog setup is handled by `node scripts/bootstrap-stripe.mjs`. It creates six AdSurf products/prices and a webhook endpoint using the API key's mode. With test keys it creates test-mode products only; it never creates live products from test credentials.

## Pricing configuration

| Plan or pack | Price | Credits |
|---|---:|---:|
| ライト monthly | ¥3,980 | 8,000 / cycle |
| スタンダード monthly | ¥9,980 | 22,000 / cycle |
| プロ monthly | ¥24,800 | 56,000 / cycle |
| Credit pack | ¥1,300 | 2,000 |
| Credit pack | ¥4,200 | 6,500 |
| Credit pack | ¥14,800 | 24,000 |

At the current rate card ($0.005 per Kie credit, ¥180/USD, and a 2.5× cost multiplier), this catalog targets about 46–52% contribution margin on monthly plans and 62% on credit packs after Japan's 10% consumption tax and Stripe's 3.6% card fee, against metered Kie usage. This excludes other AI providers, hosting, storage, support, and operating costs; it is not net profit.

Internal credit estimates and reservations are recorded in an append-only ledger with idempotency keys. Provider-cost rate cards are versioned on each video generation.

See the [architecture and operations guide](docs/ARCHITECTURE.md) for the live deployment topology, SSH access, data flows, and production runbook; [video generation behavior](docs/VIDEO_GENERATION_GUIDELINES.md) for the active generation path and legacy branches; and [the PRD](docs/PRD.md) for user journeys and product requirements.
