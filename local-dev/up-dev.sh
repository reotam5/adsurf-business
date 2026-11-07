#!/bin/bash
# adsurf local development launch (hot reload default).
# Standard dev flags only; secrets stay in local-dev/.env.compose (git-ignored).
set -euo pipefail
cd "$(dirname "$0")/.."
bash local-dev/preflight-db.sh || { echo "preflight-db FAILED - refusing to start (see local-dev/PREVIEW-SETUP.local.md)"; exit 1; }
docker compose --project-directory . --env-file local-dev/.env.compose \
  -f deploy/studio-compose.yml -f local-dev/docker-compose.local.yml -f local-dev/docker-compose.dev.yml up -d
echo "dev stack up: https://mac-mini.hair-basking.ts.net (vite HMR + api watch)"
