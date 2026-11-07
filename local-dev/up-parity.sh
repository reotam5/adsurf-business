#!/bin/bash
# adsurf production-build parity check (explicit alternate to up-dev.sh).
set -euo pipefail
cd "$(dirname "$0")/.."
bash local-dev/preflight-db.sh || { echo "preflight-db FAILED - refusing to start"; exit 1; }
docker compose --project-directory . --env-file local-dev/.env.compose \
  -f deploy/studio-compose.yml -f local-dev/docker-compose.local.yml up -d --build
echo "parity stack up (built images, no HMR)"
