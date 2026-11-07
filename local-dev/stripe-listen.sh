#!/bin/bash
# local-dev/stripe-listen.sh - start the Stripe TEST webhook listener for the local
# stack and pin its per-session signing secret into local-dev/.env.compose, then
# recreate the api so the new secret takes effect. TEST MODE ONLY: refuses any key
# that is not sk_test_/rk_test_. The whsec is written into the git-ignored env file;
# it is never printed. Tracks its own PID (local-dev/stripe-listen.pid); never
# pattern-kills other projects' stripe processes.
set -euo pipefail
cd "$(dirname "$0")/.."
ENVF=local-dev/.env.compose
PIDF=local-dev/stripe-listen.pid
KEY=$(grep -E '^STRIPE_TEST_SECRET_KEY=' "$ENVF" | tail -1 | cut -d= -f2-)
[ -n "${KEY:-}" ] || { echo "STRIPE_TEST_SECRET_KEY missing in $ENVF (see env.compose.template)"; exit 1; }
case "$KEY" in
  sk_test_*|rk_test_*) ;;
  *) echo "refusing: STRIPE_TEST_SECRET_KEY is not a TEST-mode key (sk_test_/rk_test_)"; exit 1 ;;
esac
if [ -f "$PIDF" ]; then
  OLD=$(cat "$PIDF" 2>/dev/null || true)
  if [ -n "${OLD:-}" ] && ps -p "$OLD" -o args= 2>/dev/null | grep -q "mac-mini.hair-basking.ts.net/api/studio/billing/webhook" ; then
    kill "$OLD" 2>/dev/null || true; sleep 1
  fi
  rm -f "$PIDF"
fi
LOG=local-dev/stripe-listen.log
: > "$LOG"
STRIPE_API_KEY="$KEY" nohup stripe listen \
  --events checkout.session.completed,invoice.paid,customer.subscription.updated,customer.subscription.deleted,charge.refunded \
  --forward-to https://mac-mini.hair-basking.ts.net/api/studio/billing/webhook > "$LOG" 2>&1 &
echo $! > "$PIDF"
sleep 4
WH=$(grep -oE 'whsec_[A-Za-z0-9]+' "$LOG" | head -1)
[ -n "${WH:-}" ] || { echo "no whsec in listener log; see $LOG"; exit 1; }
perl -pi -e "s/^STRIPE_TEST_WEBHOOK_SECRET=.*/STRIPE_TEST_WEBHOOK_SECRET=$WH/" "$ENVF"
grep -c '^STRIPE_TEST_WEBHOOK_SECRET=whsec_' "$ENVF" | grep -q 1 || { echo "whsec not pinned"; exit 1; }
docker compose --project-directory . --env-file "$ENVF" -f deploy/studio-compose.yml -f local-dev/docker-compose.local.yml -f local-dev/docker-compose.dev.yml up -d studio-api
echo "stripe listener running (pid $(cat "$PIDF"), log: $LOG); whsec pinned; api recreated"
