# AdSurf release & rollback runbook (v1, 2026-10-28)

Scope note (2026-11-23): the deploy-only SSH statements in this runbook cover release deploys. Read-only production debugging (logs, container inspection, read-only DB) is a separate grant with its own login; see docs/production-debug-access.md. It does not change the PR and owner-merge release gate.

Topology: repo checkout at /opt/adsurf-repo/adsurf-business (git, SSH deploy key, main).
Live prod dir /opt/adsurf-business is NOT a git repo - it is a file copy with its own
.env and Caddyfile. Never let a source sync touch prod .env / .env.* / Caddyfile.
Dev stack: compose project adsurf-dev at /opt/adsurf-repo/adsurf-dev (own db/volume,
synthetic data, third-party spend keys empty). Ingress: single Caddy container
(adsurf-business-caddy-1); apex + dev.adsurf.store (basic_auth, credential in vault).
Compose plugin binary: /opt/adsurf-repo/.tools/docker-compose (host-provenance verified).
DC=/opt/adsurf-repo/.tools/docker-compose

## 1. Develop (SSH as adsurfdev)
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

- Tag note (2026-10-28): deploying an older IMAGE_TAG on dev needs up -d --no-deps dev-api dev-web; otherwise compose tries to pull db-migrate:<tag>, which exists only for tags where db-migrate was explicitly built (hit on sha-29f6125; failed pull left state unchanged).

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

## 8. Credential rotation dependency + billing regression (2026-10-28 incident)
- BETTER_AUTH_SECRET encrypts admin_secrets at rest (AES-256-GCM; key = sha256 of
  "adsurf-admin-secrets:v1\0" + secret). Rows: 4 stripe keys, stripe-test-webhook-secret,
  google-analytics-id, microsoft-clarity-id.
- Rotating BETTER_AUTH_SECRET REQUIRES, in order:
  1. snapshot: CREATE TABLE admin_secrets_backup_<date> AS SELECT * FROM admin_secrets
  2. rewrap every row old-key -> new-key, all-or-nothing txn + in-txn verify
  3. post-commit fresh-connection decrypt verify (N/N ok)
  4. docker restart adsurf-business-api-1 -- REQUIRED: the live Stripe client is built
     ONCE at process boot from stripe-live-secret-key (env fallback has been empty since
     the 2026-10-26 move to DB-managed secrets). Without the restart billingContext stays
     null -> /api/billing/plans 503 -> payment-settings banner below the plan cards.
  5. billing regression checklist below.
- Billing regression checklist (after any api-affecting rotation/restart/deploy):
  - authenticated in-page GET /api/billing/plans -> 200 with 3 plans (not 503)
  - Plan/Credit page scrolled FULLY to bottom: payment-settings banner ABSENT
    (a top-of-page check is NOT sufficient; the banner renders below the plan cards)
  - plan cards render actual prices (JPY 3,980 / 9,980 / 24,800)
  - user credit balance unchanged
  - analytics secrets (google-analytics-id, microsoft-clarity-id) still retrieve
- 2026-10-28 incident: rotation without rewrap+restart caused the banner; fixed by
  rewrap (15:40) + api restart (15:45:38); verified end-to-end 15:46.
## 9. Credential-safe visual check (headless render, 2026-10-28)
- Never put HTTP basic-auth credentials in a browser navigation URL: browser and automation logs can retain the full URL including the credential.
- Safe path: vault write-file the gate password (file only, never printed), render in sandbox headless Chrome: google-chrome --headless=new --user-data-dir=<tmp> --screenshot=<file> "https://dev:\$(cat <vaultfile>)@dev.adsurf.store/", then delete the vault file and the throwaway profile.
- Use for pixel-level verification of frontend changes alongside curl status checks.

## Open decisions (user)
1. Caddy persistent dev-network: DONE 2026-10-28 16:05 PDT (user approved; few-second apex blip disclosed). Live /opt/adsurf-business/docker-compose.yml now attaches caddy to adsurf-dev_devnet (external). Validated after recreate: apex / 200, /vscode/ -L 200, dev gate 401 unauth + 200 authed + get-session 200, prod billing /api/billing/plans authed 200, banner absent. Pre-change compose backup: /opt/adsurf-workflow-backups/docker-compose.yml.prev-devnet-20261028-230443.
2. Mac Docker route: lima/colima user-local install (explicit yes needed) vs Docker Desktop
   GUI login for the instinct account. Queued: ask after the caddy persistence answer.

Settled (recorded for context, no user decision needed):
- Credential rotation: DONE 2026-10-28 (4 credentials + unused GCP secret deletion; the
  dependency procedure is section 8).
- Git attribution for agent-made commits: the established repo identity is applied.
- Builds: VPS-local builds work; revisit GitHub Actions/GHCR only if a concrete issue arises.
- Runbook location (2026-10-28): canonical copy is this file in the repo; the VPS deploy-dir
  copy is a pointer.

## 10. SSH development access (2026-10-28)
- Two key-only SSH identities on the VPS (62.238.29.82): `adsurfdev` (daily edit/test/git; no docker, no sudo, no prod paths) and the root deploy key (deploys only, deliberate runbook steps). Browser terminal and code-server are retired (2026-10-28): container adsurf-code-server removed and the adsurf.store/vscode route deleted from the Caddyfile.
- Private keys live in the vault (AdSurf VPS dev SSH (adsurfdev), AdSurf VPS root deploy SSH). The GitHub repo deploy key exists only on the VPS at /home/adsurfdev/.ssh/adsurf-repo-deploy; recovery = regenerate on the VPS and rotate in GitHub repo settings.
- Shared checkout: /opt/adsurf-repo/adsurf-business is root:adsurfcode setgid (group read/write). Never create sensitive files inside this tree; gitignored is not protection. Secrets stay in root-only locations (/opt/adsurf-business, /opt/adsurf-repo/adsurf-dev).
- Root never runs git on the shared checkout. All git operations run as adsurfdev with the repo deploy key: git -c core.sshCommand="ssh -i ~/.ssh/adsurf-repo-deploy -o IdentitiesOnly=yes".
- Root-side deploys build from a fresh checkout of the reviewed pushed GitHub ref, not from the shared working tree; verify the ref is the reviewed push and review source + deploy scripts deliberately. This is deliberate review, not automatic safety.
- Verified boundary (2026-10-28): adsurfdev can write in the checkout and use git; reads/writes to /opt/adsurf-business, /opt/adsurf-repo/adsurf-dev secrets, the docker socket and sudo are all denied; the account password is locked (key-only access).

### code-server retirement + restore (2026-10-28)
- Retired per user decision: container adsurf-code-server stopped and removed; /vscode route removed from /opt/adsurf-business/Caddyfile. Compose definition preserved at /opt/adsurf-business/deploy/code-server.compose.yml; prior Caddyfile at /opt/adsurf-workflow-backups/Caddyfile.prev-codeserver-teardown-20261028-235824.
- Restore: docker compose -f /opt/adsurf-business/deploy/code-server.compose.yml up -d, re-add the /vscode redir+handle_path block from the backup Caddyfile, then restart the caddy container (see gotcha below).
- Caddy bind-mount gotcha (hit live): the Caddyfile is bind-mounted into the caddy container. Editors that replace the file (sed -i, editors that write-temp-then-rename) change the host inode while the container keeps serving the OLD file; validate+reload then read the stale copy. Either edit in place (same inode, e.g. write via cat into the existing file) or `docker restart adsurf-business-caddy-1` after the edit. Verify with md5sum inside the container vs host after any Caddyfile change.

### dev-api compose recreate MUST pass --env-file (2026-11-06, incident: stuck image run fix)
- /opt/adsurf-repo/adsurf-dev/docker-compose.yml interpolates `DATABASE_URL: postgres://adsurf:${POSTGRES_PASSWORD}@dev-db:5432/adsurf` (and the db service's own POSTGRES_PASSWORD). `${POSTGRES_PASSWORD}` resolves from the compose environment, NOT from env_file.
- Running `docker compose -f docker-compose.yml -f .../studio-staging.override.yml -f .../studio-policy.override.yml up -d dev-api` without `--env-file .env.dev` recreates dev-api with an EMPTY DB password: app starts, every query fails `28P01 password authentication failed for user "adsurf"`, runner cycles error, site effectively down.
- Correct form (used for the imagefix1 deploy): `cd /opt/adsurf-repo/adsurf-dev && STUDIO_IMAGE_TAG=<tag> docker compose --env-file .env.dev -f docker-compose.yml -f /home/adsurfdev/adsurf-node-integration/deploy/studio-staging.override.yml -f /home/adsurfdev/adsurf-node-integration/deploy/studio-policy.override.yml up -d --no-deps dev-api`
- `--no-deps` is also required: the dev-api dependency chain tries to pull a nonexistent `adsurf-dev-db-migrate:latest` image otherwise.
- Verify after any recreate: `docker exec adsurf-dev-dev-api-1 sh -c 'env | grep ^DATABASE_URL'` shows the password present, and logs show no 28P01.

### Merge conflict resolution: never drop the app-home.css tail (2026-11-23, incident: account card styling lost twice)
- Symptom: Account page Plan card and deletion card render flush to their borders (no padding, status chip touching text) while every other card stays correct.
- Cause (both times): a feature branch carrying an older `apps/web/src/app-home.css` resolved a merge by taking its own whole-file copy, silently deleting rules another PR had appended to the end of the file. First fixed by PR #33 (`fix(account): restore plan and deletion card spacing`); dropped again by the PR #35 VED branch, restored by the 2026-11-23 follow-up.
- Rule: app-home.css grows by appending scoped blocks at the end of the file. When a merge touches app-home.css, diff the merge result against BOTH parents (`git diff <parent1> <merge> -- apps/web/src/app-home.css`) and confirm the result only adds or intentionally removes lines; a resolution that deletes a tail block it never touched is a stale-file overwrite, not a conflict fix. Whole-file "take ours/theirs" on app-home.css is never correct.
