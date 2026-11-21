#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
container_name="adsurf-billing-qa-${$}-${RANDOM}"
qa_token="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')"
database_name="adsurf_billing_qa_${qa_token:0:16}"
system_identifier=""
started=0
cleanup() {
  if [[ "$started" == "1" ]]; then docker rm -f "$container_name" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT INT TERM

command -v docker >/dev/null || { echo "Docker is required for the disposable billing QA database." >&2; exit 2; }
command -v node >/dev/null || { echo "Node.js is required." >&2; exit 2; }
[[ -x "$repo_root/node_modules/.bin/tsx" ]] || { echo "Install workspace dependencies first (npm ci)." >&2; exit 2; }

docker run --detach --name "$container_name" \
  --tmpfs /var/lib/postgresql/data:rw,size=1g \
  --env POSTGRES_USER=test \
  --env POSTGRES_PASSWORD="$qa_token" \
  --env POSTGRES_DB="$database_name" \
  --publish 127.0.0.1::5432 \
  postgres:17 >/dev/null
started=1
port="$(docker port "$container_name" 5432/tcp | awk -F: '{print $NF}')"
[[ "$port" =~ ^[0-9]+$ ]] || { echo "Could not allocate loopback port for QA Postgres." >&2; exit 2; }
database_url="postgres://test:${qa_token}@127.0.0.1:${port}/${database_name}"

ready=0
for _ in $(seq 1 60); do
  if docker exec "$container_name" pg_isready --username=test --dbname="$database_name" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
[[ "$ready" == "1" ]] || { echo "Disposable QA Postgres did not become ready." >&2; exit 2; }
system_identifier="$(docker exec "$container_name" psql --username=test --dbname="$database_name" --tuples-only --no-align --command='SELECT system_identifier FROM pg_control_system()')"
[[ "$system_identifier" =~ ^[0-9]{10,30}$ ]] || { echo "Could not identify the disposable Postgres container." >&2; exit 2; }

cd "$repo_root"
qa_env=(
  PATH="$PATH"
  DATABASE_URL="$database_url"
  ADSURF_BILLING_QA_DISPOSABLE=1
  ADSURF_BILLING_QA_DB_TOKEN="$qa_token"
  ADSURF_BILLING_QA_DATABASE="$database_name"
  ADSURF_BILLING_QA_SYSTEM_IDENTIFIER="$system_identifier"
  ENV_FILE=/dev/null
  TZ=UTC
  NODE_ENV=development
)
if [[ "${ADSURF_BILLING_QA_STRIPE_TEST:-0}" == "1" ]]; then
  [[ "${STRIPE_TEST_SECRET_KEY:-}" == sk_test_* ]] || { echo "Stripe TEST-only secret key required." >&2; exit 2; }
  [[ "${STRIPE_TEST_PUBLISHABLE_KEY:-}" == pk_test_* ]] || { echo "Stripe TEST-only publishable key required." >&2; exit 2; }
  [[ "${STRIPE_TEST_WEBHOOK_SECRET:-}" == whsec_* ]] || { echo "Stripe TEST webhook secret required." >&2; exit 2; }
  qa_env+=(
    ADSURF_BILLING_QA_STRIPE_TEST=1
    STRIPE_TEST_SECRET_KEY="$STRIPE_TEST_SECRET_KEY"
    STRIPE_TEST_PUBLISHABLE_KEY="$STRIPE_TEST_PUBLISHABLE_KEY"
    STRIPE_TEST_WEBHOOK_SECRET="$STRIPE_TEST_WEBHOOK_SECRET"
  )
  if [[ "${ADSURF_BILLING_QA_INTERACTIVE:-0}" == "1" ]]; then
    qa_env+=(ADSURF_BILLING_QA_INTERACTIVE=1)
  fi
  if [[ "${ADSURF_BILLING_QA_CLOCK_ONLY:-0}" == "1" ]]; then
    qa_env+=(ADSURF_BILLING_QA_CLOCK_ONLY=1)
  fi
fi
env -i "${qa_env[@]}" \
  "$repo_root/node_modules/.bin/tsx" apps/api/src/node-billing/live-readiness-test.ts
