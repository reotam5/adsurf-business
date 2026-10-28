# AdSurf release & rollback runbook (v1, 2026-10-28)

Topology: repo checkout at /opt/adsurf-repo/adsurf-business (git, SSH deploy key, main).
Live prod dir /opt/adsurf-business is NOT a git repo - it is a file copy with its own
.env and Caddyfile. Never let a source sync touch prod .env / .env.* / Caddyfile.
Dev stack: compose project adsurf-dev at /opt/adsurf-repo/adsurf-dev (own db/volume,
synthetic data, third-party spend keys empty). Ingress: single Caddy container
(adsurf-business-caddy-1); apex + dev.adsurf.store (basic_auth, credential in vault).
Compose plugin binary: /opt/adsurf-repo/.tools/docker-compose (host-provenance verified).
DC=/opt/adsurf-repo/.tools/docker-compose

## 1. Develop (code-server)
- Edit in the code-server workspace (the git checkout above).
- Commit + push from the VPS terminal:
  git -C /opt/adsurf-repo/adsurf-business add -A && git -C /opt/adsurf-repo/adsurf-business commit -m "..."
  git -C /opt/adsurf-repo/adsurf-business push origin main
- Attribution: repo config is currently "Reo Tamai <41591313+reotam5@users.noreply.github.com>".
  Agent-made commits will inherit that identity unless the user chooses a distinct one. OPEN DECISION.

## 2. Build immutable candidate images (VPS)
  TAG=sha-$(git -C /opt/adsurf-repo/adsurf-business rev-parse --short HEAD)
  docker build --target api       -t adsurf-business-api:$TAG       /opt/adsurf-repo/adsurf-business
  docker build --target web       -t adsurf-business-web:$TAG       /opt/adsurf-repo/adsurf-business
  docker build --target build     -t adsurf-business-db-migrate:$TAG /opt/adsurf-repo/adsurf-business
  (only if schema/scripts changed)
Never rebuild over an existing tag. Disk is tight (~7GB free); prune only with approval.

## 3. Deploy to dev
- Set IMAGE_TAG=$TAG in /opt/adsurf-repo/adsurf-dev/.env.dev and reference it in
  adsurf-dev compose (api/web/db-migrate image fields).
- Schema first: drizzle-kit push against dev-db, then ensure-schema
  (image adsurf-business-db-migrate:$TAG, npm run db:push -w @adsurf/api; then the
  dev-db-migrate service). Fresh DBs always need push BEFORE ensure-schema
  (ensure-schema is additive-only; its CREATE UNIQUE INDEX fails without base tables).
- $DC --env-file /opt/adsurf-repo/adsurf-dev/.env.dev -f /opt/adsurf-repo/adsurf-dev/docker-compose.yml up -d

## 4. Validate on dev (checklist)
- curl https://dev.adsurf.store/ unauthenticated = 401; with vault basic-auth credential = 200.
- Landing page renders (visual pass on a read browser lease, one-time credentialed
  navigation; credential never in chat/history).
- GET https://dev.adsurf.store/api/auth/get-session = 200.
- Feature-level check of the change. Confirm no calls leave for adsurf.store prod
  (bundle baseURL is same-origin by design; re-grep if build config changes).

## 5. Promote to prod (minimal downtime - honest: seconds-scale api/web blip, ingress hitless)
- Pre-release DB backup:
  docker exec adsurf-business-db-1 pg_dump -U adsurf adsurf > /opt/adsurf-workflow-backups/proddb-pre-$TS.sql
- Record rollback images BEFORE rebuild:
  docker tag adsurf-business-api:latest adsurf-business-api:rollback-$TS
  docker tag adsurf-business-web:latest adsurf-business-web:rollback-$TS
- Sync source (NO --delete in v1; excludes protect live env/ingress):
  rsync -a --exclude='.env' --exclude='.env.*' --exclude='Caddyfile' \
    /opt/adsurf-repo/adsurf-business/ /opt/adsurf-business/
  OPEN DECISION: enable --delete (removes stale files) or convert prod dir to a git checkout.
- Build + migrate + swap:
  cd /opt/adsurf-business && $DC --env-file .env build api web db-migrate
  $DC --env-file .env run --rm db-migrate     # additive migrations only
  $DC --env-file .env up -d api web           # brief per-container swap; caddy untouched
- Destructive schema changes are NOT routine: separate review + confirmed pg_dump first.
- Verify: https://adsurf.store/ = 200, /api/auth/get-session = 200, spot-check the feature.

## 6. Rollback
- App: retag recorded rollback images and recreate:
  docker tag adsurf-business-api:rollback-$TS adsurf-business-api:latest
  docker tag adsurf-business-web:rollback-$TS adsurf-business-web:latest
  $DC --env-file .env up -d api web
- DB: restore only from the pre-release pg_dump (requires db downtime; a decision, not routine).
- Caddy: cp /opt/adsurf-workflow-backups/Caddyfile.prev-<ts> /opt/adsurf-business/Caddyfile &&
  docker exec adsurf-business-caddy-1 caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
- Dev-network recovery (until persistent fix approved):
  docker network connect adsurf-dev_devnet adsurf-business-caddy-1

## Open decisions (user)
1. Git attribution for agent-made commits.
2. Caddy recreate window for persistent dev-network (candidate validated at
   /opt/adsurf-repo/adsurf-dev/docker-compose.caddy-devnet.candidate.yml; recreate = brief apex blip).
3. Mac Docker route: lima/colima user-local install (explicit yes needed) vs Docker Desktop
   GUI login for the instinct account.
4. Credential rotation scope (recommendation delivered; not approved).
5. GitHub Actions/GHCR builds (billable) vs VPS-local builds.
6. Commit this runbook to docs/ or keep VPS-local.
