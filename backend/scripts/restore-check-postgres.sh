#!/usr/bin/env bash
# Restore into a disposable database in the SAME server. Never overwrites the live DB.
set -euo pipefail
if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
  echo "Usage: LINKEDIN_BACKUP_DIR=... bash backend/scripts/restore-check-postgres.sh /absolute/path/backup.dump" >&2
  exit 1
fi
backup="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
if [ "${RESTORE_CHECK_CONFIRM:-}" != "1" ]; then
  echo "Set RESTORE_CHECK_CONFIRM=1 to allow a disposable restore. Ensure free disk space first." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/../.."
scratch="linkedin_restore_$(date -u +%s)_$RANDOM"
cleanup() {
  docker compose exec -T postgres sh -lc 'dropdb -U "$POSTGRES_USER" --if-exists --force "$1"' sh "$scratch" < /dev/null > /dev/null || true
}
trap cleanup EXIT

docker compose exec -T postgres sh -lc 'createdb -U "$POSTGRES_USER" "$1"' sh "$scratch" < /dev/null
docker compose exec -T postgres sh -lc 'pg_restore -U "$POSTGRES_USER" -d "$1" --exit-on-error --no-owner --no-acl' sh "$scratch" < "$backup"
echo "Restored table count:"
docker compose exec -T postgres sh -lc 'psql -U "$POSTGRES_USER" -d "$1" -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema = '\''public'\''"' sh "$scratch" < /dev/null
echo "Restored customer count:"
docker compose exec -T postgres sh -lc 'psql -U "$POSTGRES_USER" -d "$1" -Atc "SELECT count(*) FROM \"User\""' sh "$scratch" < /dev/null
echo "Disposable restore passed. Dropping $scratch."
