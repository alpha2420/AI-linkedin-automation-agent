# LinkedIn suite: first PostgreSQL migration rollout

This release replaces automatic `prisma db push` with the reviewed `0_init` migration. Existing Hostinger databases already contain these tables, so **do not restart backend or worker immediately after pulling this release**. Mark the baseline applied only after a clean drift check and a verified backup. A new empty database needs only `prisma migrate deploy`; it must not run `migrate resolve`.

Run from `/home/go4database.in/public_html/Go4Database/AI-linkedin-automation-agent` on the Hostinger server. Do not paste credentials or backup files into chat.

## Existing PostgreSQL database

1. Pull the reviewed commit and build images while the old containers are still running:

   ```sh
   cd /home/go4database.in/public_html/Go4Database || exit 1
   git pull --ff-only origin main || exit 1
   cd AI-linkedin-automation-agent || exit 1
   docker image tag linkedin-assistant-backend:latest linkedin-assistant-backend:pre-migrations
   docker compose build backend worker || exit 1
   ```

2. Pause active campaigns in the UI. Stop writers for a consistent database and media backup:

   ```sh
   docker compose stop worker backend || exit 1
   bash backend/scripts/backup-postgres.sh || exit 1
   backup_file="$(find /root/go4database-backups/linkedin -maxdepth 1 -type f -name 'linkedin-*.dump' | sort | tail -n 1)"
   test -n "$backup_file" || exit 1
   RESTORE_CHECK_CONFIRM=1 bash backend/scripts/restore-check-postgres.sh "$backup_file" || exit 1
   files_backup="/root/go4database-backups/linkedin/files-$(date -u +%Y%m%dT%H%M%SZ)"
   mkdir -m 700 -p "$files_backup" || exit 1
   docker compose cp backend:/app/uploads "$files_backup" || exit 1
   docker compose cp backend:/app/user_data "$files_backup" || exit 1
   ```

   The restore check creates and drops a **disposable database**; it does not overwrite production. Ensure the server has enough free disk space first. The two `docker compose cp` commands also preserve browser profiles and uploaded media outside the website root.

3. Compare the **live** schema to the checked-in Prisma schema. Exit code 0 means no difference. Exit code 2 means drift: **stop and review the SQL difference**, do not baseline automatically.

   ```sh
   docker compose run --rm -T --no-deps backend sh -lc 'npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code' < /dev/null || exit 1
   ```

4. Mark the existing tables as the baseline, move old public media references into owner directories, and start the services:

   ```sh
   docker compose run --rm -T --no-deps backend npx prisma migrate resolve --applied 0_init < /dev/null || exit 1
   docker compose run --rm -T --no-deps backend node dist/scripts/migrateLegacyUploads.js < /dev/null || exit 1
   docker compose up -d --no-deps backend || exit 1
   docker compose up -d --no-deps worker || exit 1
   docker compose exec -T backend npx prisma migrate status < /dev/null || exit 1
   bash backend/scripts/check-live-operations.sh
   ```

   If `migrate resolve` says the migration is already applied, run `migrate status` and continue only when it reports up to date. The media mover is repeatable. It copies media and changes post URLs but leaves the old files on disk, so an interruption is recoverable; the new API no longer serves the old unowned URLs.
   If uploaded media URLs use a public hostname other than `go4database.in`, add it to `UPLOAD_ALLOWED_HOSTS` in `backend/.env` before running the media mover.

5. Build the frontend and restart LiteSpeed after the backend is healthy:

   ```sh
   cd frontend || exit 1
   npm run build || exit 1
   systemctl restart lshttpd
   ```

## Backups and alerts

- Run `bash backend/scripts/backup-postgres.sh` daily from a root-only scheduled job. The default location is `/root/go4database-backups/linkedin`, outside the website root. Set `LINKEDIN_BACKUP_DIR` to another private path if needed. Keep an off-server encrypted copy and periodically run the disposable restore check.
- Run `bash backend/scripts/check-live-operations.sh` from monitoring at least every two minutes. Exit 0 is healthy; nonzero output identifies a stopped container, stale worker, or invitations needing manual review. Connect nonzero exits to your VPS alert channel. The API also creates an in-app `WORKER_OFFLINE` notification for owners with running campaigns when the worker heartbeat is stale.
- Review `/api/admin/operations/health` in the admin console for account sign-in, browser, proxy configuration, queue, and failure details. It does not expose proxy passwords.

## Live failure exercises

Use a test account and a paused test campaign. Do not intentionally crash a worker during an active Send:

1. **Worker restart:** While the test campaign is paused, `docker compose restart worker`; the heartbeat should become healthy within one minute. If a prospect was `PROCESSING` when a real worker failure occurred, it must become `REVIEW_REQUIRED` and the campaign must pause after recovery.
2. **Browser failure:** Close the test browser, then try one invitation during working hours. A `NO_BROWSER_SESSION` result must pause immediately and give a browser/worker action message.
3. **Proxy failure:** In staging, configure an invalid proxy, start one test campaign, and verify the worker reports a failure and pauses after at most three consecutive browser/network errors. Restore the working proxy and confirm sign-in before resuming. Do not deliberately change the production proxy used by customer campaigns.
4. **Uncertain send:** In staging, simulate a Send without LinkedIn confirming Pending. It must become `REVIEW_REQUIRED`, pause campaigns sharing the account, and require manual inspection/reconciliation before retry.

Local unit tests cover these state transitions. Only the Hostinger exercises can establish the live browser/proxy behavior; record their actual output before claiming that production is verified.
