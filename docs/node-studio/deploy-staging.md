# Staging deploy runbook (Node Studio)

Scope: dev.adsurf.store only. Production deploys follow the canonical
`docs/RELEASE-RUNBOOK.md` on `main` and need the owner's explicit go-ahead after
staging verification. No paid AI calls, no production changes, no broad Docker
prunes. Disk policy: `docs/DEV-IMAGE-RETENTION.md`.

## Layout on the VPS

- Compose project `adsurf-dev` at `/opt/adsurf-repo/adsurf-dev` (own database,
  volumes, Stripe test keys, synthetic data).
- Always run compose with the env file, or `DATABASE_URL` resolves with a blank
  password and the API fails in confusing ways:

  ```sh
  DC=/opt/adsurf-repo/.tools/docker-compose
  cd /opt/adsurf-repo/adsurf-dev
  $DC --env-file .env.dev -f docker-compose.yml \
      -f deploy/studio-staging.override.yml -f deploy/studio-policy.override.yml ps
  ```

- `deploy/studio-policy.override.yml` is applied LAST and hard-pins the running
  images and feature flags (currently `adsurf-dev-studio-api:sha-1df4aab` and
  `adsurf-dev-web:sha-41691a8`, with `STUDIO_RUNS_ENABLED=1`,
  `WORKFLOW_STARTS_ENABLED=1`, `STUDIO_RUNNER_ENABLED=1`, files
  library/reuse/uploads ON, cleanup/retention OFF, marketplace purchases OFF).
  It wins over `STUDIO_IMAGE_TAG` in `.env.dev`. Update the pins there when
  deploying a new build, and keep the flag intent deliberate.

## Building images

- Build targets are `studio-api` and `studio-web` in the root `Dockerfile`. The
  default `api`/`web` targets are the legacy fake-auth Nitro stack — do not use
  them for studio deploys.
- The VPS is amd64; the Mac build host is arm64. Build for `linux/amd64`,
  export, transfer and `docker load` on the VPS.
- Build from a verified clean snapshot: `git archive` the exact pushed commit
  from a real checkout, extract fresh, and confirm the commit. The Mac source
  directory is a snapshot, NOT a git repo — a stale snapshot once produced a
  byte-identical "new" build that silently missed the fix (2026-11-06).
- Content-verify the built image before deploying (e.g. grep the web bundle or
  API dist for the expected change). A build-marker file alone proves nothing.
- Never rebuild over an existing tag. Use `sha-$(git rev-parse --short HEAD)`.

## Schema migrations (studio)

- Canonical studio schema: `apps/api/src/node-studio/migration.sql`, applied by
  `scripts/ensure-studio-schema.mjs` (transaction + advisory lock; idempotent;
  safe to re-run). The compose `dev-db-migrate` service is the legacy non-studio
  migration and does NOT touch studio tables; API/worker run no migrations at
  startup.
- Run studio migrations manually with the `studio-migrate` image built from the
  same commit as the deploy. It MUST be `studio-migrate:sha-d7e0228` or later:
  older studio-migrate images re-create the superseded
  `studio_assets_acquisition_shape_v2` constraint alongside v3 and break
  `save-to-files` (`saved_output` acquisition). d7e0228 replaced the orphan
  one-off migration file with the canonical v3 migration (v2 is dropped only
  after v3 exists, so fresh builds, upgrades and re-runs all converge on v3).
- Destructive schema changes are never routine: separate review and a confirmed
  dump first.

## Deploy steps

1. Confirm the commit is pushed and is the intended reviewed ref.
2. Build `studio-api`/`studio-web` (amd64) from a verified snapshot, tag with
   the short sha, transfer, `docker load`.
3. Apply the studio migration (studio-migrate image, same commit) when schema
   changed; verify the resulting constraint/table state on the dev database.
4. Update the image pins in `deploy/studio-policy.override.yml`.
5. `$DC --env-file .env.dev -f docker-compose.yml -f deploy/studio-staging.override.yml -f deploy/studio-policy.override.yml up -d`
6. Validate: `curl -s -o /dev/null -w '%{http_code}' https://dev.adsurf.store/`
   is 401 unauthenticated (basic-auth gate); authenticated session and
   feature-level checks through the user's own path; inspect pixels for UI
   changes. Confirm nothing calls production services.
7. Record `df -B1 /` free bytes and container health. Retention follows
   `docs/DEV-IMAGE-RETENTION.md` (dry run, then `--apply --replacement-verified`
   once; no unattended pruning; databases, volumes, backups and prod images are
   never touched).

## Known pitfalls

- Static assets carry 30d immutable cache headers by design (content-hashed
  filenames); `index.html` is no-cache. A correct build produces new asset
  filenames; if the filename did not change, suspect the source snapshot, not
  the cache.
- Cloudflare's edge caches assets by URL ignoring query strings; orphaned stale
  entries are harmless once nothing references them.
- VPS disk is tight (~3 GB free). Do not import images without checking `df`
  first, and never run a broad `docker system prune`.
