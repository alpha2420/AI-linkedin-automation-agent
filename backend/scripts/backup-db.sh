#!/usr/bin/env bash
# Kept for existing cron jobs; production now runs PostgreSQL, not SQLite.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "$SCRIPT_DIR/backup-postgres.sh" "$@"
