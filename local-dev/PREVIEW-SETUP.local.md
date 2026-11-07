
## Dev loop (hot reload) - DEFAULT local launch

Default local development launch is the reproducible script (runs the DB preflight guardrail first, then the compose command below):

    bash local-dev/up-dev.sh

Equivalent explicit form (what the script runs):

    docker compose --project-directory . --env-file local-dev/.env.compose \
      -f deploy/studio-compose.yml -f local-dev/docker-compose.local.yml \
      -f local-dev/docker-compose.dev.yml up -d

- studio-web: Vite dev server (HMR). Measured edit -> visible in browser through
  https://mac-mini.hair-basking.ts.net: ~0.8s, module-level Fast Refresh, no page reload.
- studio-api: tsc -w + node --watch-path dist (mirrors the canonical CMD). Measured
  source edit -> healthy /api/health through the route: ~4.7s (brief restart window).
  NOTE: the repo's `npm run dev` (tsx watch src/server.ts) never listens - server.ts
  only calls app.listen when argv[1] ends with server.js; use the override's command.
- studio-worker is pinned to its own image (adsurf-local-studio-worker:local) so the
  dev api build never retags it.
- Only routing change: local-dev/Caddyfile.dev proxies / to vite (web:5173) with
  `header_up Host localhost` for Vite's allowedHosts; HMR websocket passes through
  tailscale serve -> caddy -> vite (verified, wss 101). /api routing unchanged.
- File watching uses CHOKIDAR_USEPOLLING=true (honored by Vite) for virtiofs mounts.

Production-build parity check (built frontend behind nginx, built api):

    bash local-dev/up-parity.sh

Equivalent explicit form: the compose command WITHOUT `-f local-dev/docker-compose.dev.yml`,
with `--build`.

## Known limits (M0 closeout, 2026-11-06)

- Full Mac reboot persistence is UNTESTED (reboot not permitted on this host). The
  launchd job is verified via bootout/bootstrap/kickstart only: registered arguments
  invoke bash local-dev/up-dev.sh (guarded path incl. preflight).
- Local compose render (合成プレビュー) is unavailable: the containment supervisor is
  deferred (see Linear: supervisor containment qualification issue). The free-quote
  dialog cannot render until then; provider quotes 503 by design. Paid AI runs stay
  disabled (STUDIO_RUNS_ENABLED=0).
- Database targets: the preserved preview DB is port 54429 ONLY (cluster system id
  anchored in expected-db.env). The old host dev DB on 54329 must never be targeted;
  preflight-db.sh fails closed if the target does not match. An earlier incident
  touched the wrong DB; the guardrail is the fix - keep it mandatory.

## Stripe TEST webhook listener (billing verification path)

The local billing webhook path needs a `stripe listen` forwarder (TEST keys only).
Its signing secret (whsec_...) is minted PER LISTEN SESSION, so after any listener
restart the api must pick up the new secret. One command does all of it:

    bash local-dev/stripe-listen.sh

It (re)starts the listener forwarding to the durable route's webhook endpoint, pins
the fresh whsec into the git-ignored local-dev/.env.compose (never printed), and
recreates studio-api. Without a running listener, checkout completes at Stripe but
no webhook arrives and no credits are granted.
