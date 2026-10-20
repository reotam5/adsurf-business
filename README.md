# AdSurf Business

日本の店舗・中小事業者向けAI動画広告制作SaaS。ユーザー情報をもとに10の専門ロールが日本語で企画し、各シーン・ショットごとに動画を生成します。生成後の自動結合は行わず、ユーザーが「最終動画をダウンロード」を選んだときだけFFmpegで結合します。

## Stack

- Web: React 19, TypeScript, Vite, Tailwind CSS 4, Radix UI primitives, Lucide
- API and worker: Fastify, Better Auth, Drizzle ORM, PostgreSQL
- Payments: Stripe Checkout, Billing Portal, signed webhooks, recurring and one-time prices
- AI: Kie.ai adapter. Text planning uses the configured Gemini 3.8 Flash model; shot generation uses Gemini Omni Video. Model IDs are environment-configurable.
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

`docker compose up -d --build` runs PostgreSQL, API, worker, static web app, and Caddy. The database is private to the Docker network and bound to loopback for local administration. Before first start, apply the schema with `docker compose run --rm api npm run db:push`. Configure the public hostname, SMTP sender, Google OAuth callback, Kie.ai API key, R2 bucket credentials, and Stripe live-mode keys and webhook before accepting customer payments.

Stripe catalog setup is handled by `node scripts/bootstrap-stripe.mjs`. It creates six AdSurf products/prices and a webhook endpoint using the API key's mode. With test keys it creates test-mode products only; it never creates live products from test credentials.

## Pricing configuration

| Plan or pack | Price | Credits |
|---|---:|---:|
| Starter monthly | ¥2,980 | 4,000 / cycle |
| Growth monthly | ¥7,980 | 12,000 / cycle |
| Studio monthly | ¥19,800 | 32,000 / cycle |
| Credit pack | ¥1,000 | 2,000 |
| Credit pack | ¥3,000 | 6,000 |
| Credit pack | ¥10,000 | 20,000 |

Internal credit estimates and reservations are recorded in an append-only ledger with idempotency keys. Provider-cost rate cards are versioned on each video generation.

See [the PRD](docs/PRD.md) for user journeys, agent requirements, prompt consistency, editing, and acceptance criteria.
