#!/bin/bash
# local-dev/preflight-db.sh - startup safety guard (M0 incident hardening).
# Refuses to let compose up / schema migrations run against an unintended database.
# Usage: bash local-dev/preflight-db.sh [env-file]   (default: local-dev/.env.compose)
# Exits 0 only when DATABASE_URL resolves to the verified intended local target.
set -uo pipefail
cd "$(dirname "$0")/.."
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
ENV_FILE="${1:-local-dev/.env.compose}"
EXPECT_FILE="local-dev/expected-db.env"
fail() { echo "PREFLIGHT FAIL: $*" >&2; exit 1; }
[ -f "$ENV_FILE" ] || fail "env file $ENV_FILE not found"
[ -f "$EXPECT_FILE" ] || fail "$EXPECT_FILE missing - run: bash local-dev/derive-expected-db.sh"
URL=$(grep -E '^DATABASE_URL=' "$ENV_FILE" | tail -1 | cut -d= -f2-)
[ -n "$URL" ] || fail "DATABASE_URL missing in $ENV_FILE"
command -v node >/dev/null || fail "node not found on PATH"
PARSED=$(DATABASE_URL="$URL" node -e 'const u=new URL(process.env.DATABASE_URL);console.log([u.username,u.password,u.hostname,u.port||"5432",u.pathname.slice(1)].join("\n"))') || fail "DATABASE_URL is not a valid URL"
DBUSER=$(printf '%s\n' "$PARSED" | sed -n 1p)
DBPASS=$(printf '%s\n' "$PARSED" | sed -n 2p)
HOST=$(printf '%s\n' "$PARSED" | sed -n 3p)
PORT=$(printf '%s\n' "$PARSED" | sed -n 4p)
DB=$(printf '%s\n' "$PARSED" | sed -n 5p)
. "./$EXPECT_FILE"
: "${EXPECTED_DB_PORT:?missing}" "${EXPECTED_DB_NAME:?missing}"
case "$HOST" in
  host.docker.internal|127.0.0.1|localhost) ;;
  *) fail "DATABASE_URL host '$HOST' is not a local host - refusing (never target remote/prod from local compose)";;
esac
[ "$PORT" = "$EXPECTED_DB_PORT" ] || fail "DATABASE_URL port $PORT != expected $EXPECTED_DB_PORT (per $EXPECT_FILE). Wrong-target guard: refusing."
[ "$DB" = "$EXPECTED_DB_NAME" ] || fail "database '$DB' != expected '$EXPECTED_DB_NAME'. Refusing."
HH="$HOST"; [ "$HOST" = "host.docker.internal" ] && HH="127.0.0.1"
command -v psql >/dev/null || fail "psql not found on host PATH"
ACTDB=$(PGPASSWORD="$DBPASS" psql -h "$HH" -p "$PORT" -U "$DBUSER" -d "$DB" -tAc 'select current_database()' 2>/dev/null) || fail "cannot connect to $HH:$PORT/$DB as $DBUSER"
[ "$ACTDB" = "$EXPECTED_DB_NAME" ] || fail "connected db '$ACTDB' != expected '$EXPECTED_DB_NAME'"
if [ -n "${EXPECTED_SYSTEM_IDENTIFIER:-}" ]; then
  SYSID=$(PGPASSWORD="$DBPASS" psql -h "$HH" -p "$PORT" -U "$DBUSER" -d "$DB" -tAc 'select system_identifier from pg_control_system()' 2>/dev/null)
  [ "$SYSID" = "$EXPECTED_SYSTEM_IDENTIFIER" ] || fail "cluster system_identifier mismatch - this is not the intended DB cluster (refusing)"
fi
FP=$(PGPASSWORD="$DBPASS" psql -h "$HH" -p "$PORT" -U "$DBUSER" -d "$DB" -tAc "${EXPECTED_FINGERPRINT_SQL:-select count(*) from studio_workflows}" 2>/dev/null)
[ "${FP:-0}" -ge "${EXPECTED_FINGERPRINT_MIN:-1}" ] || fail "fingerprint returned '${FP:-none}' (< ${EXPECTED_FINGERPRINT_MIN:-1}) - this is not the preserved preview DB"
echo "PREFLIGHT PASS: $HH:$PORT/$DB fingerprint=$FP"
