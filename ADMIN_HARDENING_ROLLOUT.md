# Admin and session hardening rollout

This change is local code until it is reviewed, published, and deployed. It adds a PostgreSQL migration (`20261012_user_lifecycle`), so deploy the database change with the backend image before restarting the worker. Do not use `prisma db push` on production.

## Before deploying

1. Check the Admin Console for running campaigns, processing jobs, and live browsers. Schedule the rollout when no invitation is mid-send.
2. Run the existing PostgreSQL backup and disposable restore-check scripts in `backend/scripts/`. Keep the latest verified database and file-volume backups.
3. If any customer uses n8n webhooks, set `N8N_WEBHOOK_ALLOWED_HOSTS` in `backend/.env` to the comma-separated **hostnames** of those HTTPS destinations before restarting the backend and worker. Use `host:port` for a nonstandard port. An empty allowlist blocks webhook delivery. Do not put full URLs, paths, or secrets in this variable.
4. Rotate credentials and tokens that have appeared in screenshots or chat history. In particular, rotate the JWT secret, Gemini key, LinkedIn client secret, proxy password, and cookie-import key if they were exposed. Rotating the JWT secret signs out existing sessions; rotating the cookie-import key invalidates previously encrypted imported sessions. Plan those changes separately from this rollout.

## Deploy and verify

1. Pull the reviewed commit on the server and rebuild the backend and worker images. The backend entrypoint runs `prisma migrate deploy`; the worker checks migration status and starts after the backend is healthy.
2. Build the frontend and restart the web server using the established Hostinger procedure.
3. Verify `/health`, `prisma migrate status`, worker heartbeat, and the Admin Console operations panel.
4. In Admin Console → Users, create a test customer, sign in, reset their password, and confirm the old session is rejected. Test deactivation with an idle account, then reactivate it. Test deletion only on a disposable test customer after verifying backups.
5. If n8n is configured, send a test webhook to each allowed destination. If LinkedIn automation is configured, check proxy connectivity and a manual browser session before resuming campaigns.

## Known operating limits

- Worker job concurrency remains one. Do not raise it until a live multi-account load test confirms CPU, browser memory, proxy capacity, and invitation outcomes.
- Redis locks serialize the browser actions wrapped by the shared account lock across the API and worker. A crash leaves a lease for at most 30 minutes; an unavailable Redis service blocks these actions instead of allowing overlapping ones. Run a live multi-account test before increasing worker concurrency.
- Admin deletion removes active customer records and uploaded/browser files. Database backups and diagnostic archives follow their separate retention process.
