#!/bin/bash
# local-dev/derive-expected-db.sh - capture the INTENDED local DB target from an
# OPERATOR-EXPLICIT trusted source .env (never scan/bless whatever happens to exist).
# Usage: bash local-dev/derive-expected-db.sh --trust-source /path/to/trusted/.env
# Writes the nonsecret local-dev/expected-db.env consumed by preflight-db.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
SRC=""
while [ $# -gt 0 ]; do case "$1" in --trust-source) SRC="${2:-}"; shift 2;; *) echo "unknown arg: $1" >&2; exit 2;; esac; done
[ -n "$SRC" ] && [ -f "$SRC" ] || { echo "refusing to derive: pass --trust-source PATH to the operator-confirmed intended .env (the file whose DATABASE_URL points at the DB you mean to preserve)" >&2; exit 2; }
grep -qE '^DATABASE_URL=' "$SRC" || { echo "no DATABASE_URL in $SRC" >&2; exit 1; }
URL=$(grep -E '^DATABASE_URL=' "$SRC" | tail -1 | cut -d= -f2-)
PORT=$(printf '%s' "$URL" | sed -E 's#^postgres(ql)?://[^@/]+@[^/:?]+:([0-9]+)/.*#\2#')
DB=$(printf '%s' "$URL" | sed -E 's#^postgres(ql)?://[^@/]+@[^/:?]+:[0-9]+/([^?]+).*#\2#')
DBUSER=$(printf '%s' "$URL" | sed -E 's#^postgres(ql)?://([^:@]+).*#\2#')
SYSID=$(psql "$URL" -tAc "select system_identifier from pg_control_system()" 2>/dev/null | tr -d '[:space:]')
[ -n "${SYSID:-}" ] || { echo "could not read system_identifier from the trusted target - is that DB up?" >&2; exit 1; }
cat > local-dev/expected-db.env <<EOF
# Nonsecret intended-target record, derived from operator-trusted source: $SRC
# Derived at: $(date -u +%FT%TZ). Re-run derive-expected-db.sh --trust-source <env> if the intended target changes.
EXPECTED_DB_PORT=$PORT
EXPECTED_DB_NAME=$DB
EXPECTED_DB_USER=$DBUSER
EXPECTED_FINGERPRINT_SQL="select count(*) from studio_workflows"
EXPECTED_FINGERPRINT_MIN=1
EXPECTED_SYSTEM_IDENTIFIER=$SYSID
EOF
echo "expected-db.env written from trusted source $SRC (port=$PORT db=$DB user=$DBUSER sysid=$SYSID)"
