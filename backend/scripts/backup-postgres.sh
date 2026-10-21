#!/usr/bin/env bash
# Consistent, private custom-format backup of the Compose PostgreSQL database.
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
BACKUP_DIR="${LINKEDIN_BACKUP_DIR:-/root/go4database-backups/linkedin}"
RETENTION_DAYS="${DB_BACKUP_RETENTION_DAYS:-14}"
case "$RETENTION_DAYS" in ''|*[!0-9]*) echo "DB_BACKUP_RETENTION_DAYS must be a number." >&2; exit 1 ;; esac
mkdir -p "$BACKUP_DIR"
cd "$COMPOSE_DIR"

backup="$BACKUP_DIR/linkedin-$(date -u +%Y%m%dT%H%M%SZ).dump"
partial="$(mktemp "$BACKUP_DIR/.partial.XXXXXX")"
trap 'rm -f "$partial"' EXIT
docker compose exec -T postgres sh -lc 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner --no-acl' < /dev/null > "$partial"
test -s "$partial"
docker compose exec -T postgres pg_restore --list < "$partial" > /dev/null
mv "$partial" "$backup"
trap - EXIT
sha256sum "$backup" > "$backup.sha256"
echo "Backup verified: $backup"
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'linkedin-*.dump' -o -name 'linkedin-*.dump.sha256' \) -mtime "+$RETENTION_DAYS" -delete
