#!/usr/bin/env bash
set -Eeuo pipefail

cd /opt/adsurf-business
exec 9>/run/lock/adsurf-postgres-backup.lock
flock -n 9 || exit 0

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
restore_db="adsurf_restore_verify"
object_key="system-backups/postgres/adsurf_${stamp}.dump"
dump="$(mktemp /tmp/adsurf-postgres-backup.XXXXXX.dump)"
chmod 600 "$dump"

cleanup() {
  docker compose exec -T db dropdb -U adsurf --if-exists "$restore_db" >/dev/null 2>&1 || true
  rm -f "$dump"
}
trap cleanup EXIT

docker compose exec -T db sh -c 'pg_dump --format=custom --no-owner --no-acl -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$dump"
bytes="$(wc -c < "$dump" | tr -d ' ')"
if [[ "$bytes" -lt 100 ]]; then
  echo "PostgreSQL backup is unexpectedly small" >&2
  exit 1
fi

# Validate the archive and restore it into a disposable database before upload.
docker compose exec -T db pg_restore --list - < "$dump" >/dev/null
docker compose exec -T db dropdb -U adsurf --if-exists "$restore_db" >/dev/null
docker compose exec -T db createdb -U adsurf "$restore_db"
docker compose exec -T db pg_restore --exit-on-error -U adsurf --dbname="$restore_db" - < "$dump"
counts="$(docker compose exec -T db psql -U adsurf -d "$restore_db" -At <<'SQL'
SELECT count(*) FROM "user";
SELECT count(*) FROM projects;
SELECT count(*) FROM jobs;
SQL
)"
if [[ "$(printf '%s\n' "$counts" | wc -l | tr -d ' ')" -ne 3 ]]; then
  echo "PostgreSQL restore verification returned no result" >&2
  exit 1
fi

cat "$dump" | docker compose run --rm --no-deps -T worker node dist/r2-backup.js "$object_key" "$bytes"
echo "Verified PostgreSQL backup uploaded: key=$object_key bytes=$bytes restore_counts=$counts"
