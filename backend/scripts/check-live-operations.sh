#!/usr/bin/env bash
# Read-only Hostinger check. Prints actionable alerts and exits nonzero on a problem.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/../.."

services="$(docker compose ps --status running --services)"
for service in postgres redis backend worker; do
  if ! printf '%s\n' "$services" | grep -qx "$service"; then
    echo "ALERT: $service is not running. Run: docker compose ps; docker compose logs --tail=80 $service" >&2
    exit 2
  fi
done

row="$(docker compose exec -T postgres sh -lc 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -F " " -c "
SELECT
COALESCE((SELECT EXTRACT(EPOCH FROM now() - \"updatedAt\")::integer FROM \"WorkerHeartbeat\" WHERE id = '\''queue-worker'\''), -1),
(SELECT count(*) FROM \"Campaign\" WHERE status = '\''RUNNING'\''),
(SELECT count(*) FROM \"CampaignProspect\" WHERE status = '\''REVIEW_REQUIRED'\'');
"' < /dev/null)"
read -r heartbeat_age running reviews <<< "$row"
echo "Worker heartbeat age: ${heartbeat_age}s | Running campaigns: $running | Invitation outcomes needing review: $reviews"
attention=0
if [ "$heartbeat_age" -lt 0 ] || [ "$heartbeat_age" -gt 45 ]; then
  echo "ALERT: worker heartbeat is missing or stale. Check worker logs and browser state before resuming campaigns." >&2
  attention=1
fi
if [ "$reviews" -gt 0 ]; then
  echo "REVIEW: inspect each REVIEW_REQUIRED profile on LinkedIn and reconcile it in the campaign. Do not retry blindly." >&2
  attention=1
fi
if [ "$running" -gt 0 ] && [ "$heartbeat_age" -gt 45 ]; then
  echo "ALERT: campaigns show RUNNING while the worker is stale; no new invitations can progress." >&2
  attention=1
fi
exit "$attention"
