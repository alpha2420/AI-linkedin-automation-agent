# LinkedIn suite: operations and release notes

The current suite includes managed accounts, campaign imports, connection attempts, follow-ups, a shared inbox, content scheduling, and an admin CRM. The campaign page now exposes worker health, schedule state, campaign and account daily counts, outstanding invites, and the reason sending is waiting.

## Admin Console dashboard

- The Dashboard tab combines recorded invitation activity, account and campaign performance, inbox records, worker health, and current review backlogs. The global account selector and 7/30/90-day filter apply to the report; campaign results can be searched and exported as CSV.
- Legacy campaigns without an explicit account are attributed to their owner's oldest managed account, which is also the browser selected by the worker for those campaigns.
- UTC days determine the reporting window. **Sent** means an invitation with a recorded `sentAt`; **accepted from sends** is the subset of those invitations currently accepted. The trend chart plots acceptance on its actual date, so its accepted line can include invitations sent before the selected window. Follow-up attempts are recorded before the send is attempted, so they are not a confirmed-delivery metric.
- Queued, failed, and invitation-review counts are current states, independent of the time filter. Inbox records are saved CRM interactions, not a complete count of LinkedIn messages. The suite does not currently record InMail activity.
- Admins can open a campaign's **Needs review** list, inspect the exact profile using the managed account browser, and record Not sent, Invited, or Accepted. This writes a local audit event; it does not click Send on LinkedIn. The campaign stays paused until explicitly resumed.

## Admin setup and launch

- **Setup & launch** gives administrators a three-step path: add/connect a managed LinkedIn account, import leads, and create a paused campaign. Existing user workspaces and campaign limits are reused.
- Credential sign-in occurs directly in that account's isolated live browser. The application does not collect or store LinkedIn passwords or 2FA keys, and does not promise a permanent session.
- Optional cookie import accepts a Cookie-Editor JSON export containing `li_at` and only LinkedIn-domain cookies. The backend encrypts it with `LINKEDIN_COOKIE_IMPORT_KEY`, puts it in Redis for at most 15 minutes, and queues only an opaque one-time token. The worker consumes and deletes the encrypted payload before applying cookies. No cookie value is written to the campaign database or audit record. This feature stays unavailable until a 32-byte base64 key is configured in `backend/.env` (for example, with `openssl rand -base64 32`). Back up that key securely and never commit it.
- After either method, the admin must inspect the live LinkedIn profile, affirm it is the intended account, and run **Confirm sign-in**. The worker checks for LinkedIn's signed-in navigation before marking the account connected. Admin campaign Start rejects accounts that are not connected.
- CSV/XLS/XLSX mapping and direct person-profile URL paste are the only lead import choices shown in admin setup. Search, Sales Navigator, Recruiter, event, post, and company source collectors are not implemented. Company URLs are not people and cannot receive invitations.

## Invitation outcome rules

- An invitation is recorded as sent only after LinkedIn shows a Pending state or an explicit sent confirmation.
- A Send click with no confirmation becomes `REVIEW_REQUIRED`; the campaign pauses. A worker restart during a `PROCESSING` invitation has the same result.
- The operator opens that exact profile on LinkedIn and records **Not sent**, **Invited**, or **Accepted**. **Not sent** returns the row to the queue, but the operator must then resume the campaign.
- Other campaigns sharing that LinkedIn account pause while any invitation outcome remains unconfirmed.
- If LinkedIn signs an account out during a send, the worker marks that managed account disconnected and pauses every running or waiting campaign sharing its browser. A confirmed sign-in is required before a managed campaign can resume. Account chat sweeps, invitation acceptance checks, and follow-ups also wait while the account is disconnected. A restriction pauses all campaigns on the account but does not falsely label the login as expired.
- Three consecutive interface or network failures in a campaign pause every campaign sharing that account. This prevents a changed LinkedIn page or broken proxy from consuming the rest of a lead list. The operator must inspect the live browser and failed profiles before resuming.
- Campaign and account limits apply together to campaign invitations. The account limit is shared across its campaigns; manual invitations sent outside campaigns are not yet included in this count.
- After a campaign finishes sending, the worker continues checking its outstanding invitations for acceptance; enabled follow-ups can then run after their configured delay.

## Safe rollout

1. Back up the database and persistent `backend_user_data` browser profiles.
2. Build and restart the backend and worker, then build the frontend. Keep existing campaigns paused while checking account login and proxy connectivity.
3. Open one existing campaign and confirm the **Campaign operating status** card shows a healthy worker, the correct timezone and daily counts.
4. Run a small campaign during its working window. Check one real invitation on LinkedIn and compare it with the recorded status before increasing volume.
5. If the worker restarts or LinkedIn does not confirm a send, resolve every **Needs review** row before resuming.

## Remaining production work

- The system still uses browser automation. LinkedIn states that unauthorized automation can result in restrictions; no browser or proxy setting guarantees an account will stay signed in or unrestricted. See [LinkedIn's invitation restrictions](https://www.linkedin.com/help/linkedin/answer/a551012/types-of-restrictions-for-sending-invitations) and [prohibited software guidance](https://www.linkedin.com/help/linkedin/answer/a1341387).
- Startup now uses the checked-in Prisma migration. Existing PostgreSQL installations must follow [the one-time baseline and backup rollout](POSTGRES_ROLLOUT.md) before restarting; a local build does not prove that the live schema has no drift.
- Verify a full backend, worker, Postgres, Redis, browser, and UI test on the deployed host. Local build and unit tests do not establish live LinkedIn behavior.
- Session cookies can expire or be revoked without notice, and LinkedIn can require a login challenge or restrict invitations. The recovery path is to pause, inspect the live account browser, complete the challenge manually, confirm sign-in, review any unconfirmed invitation, and then resume. Neither a proxy nor randomized delays guarantees a lasting session or removes LinkedIn's restrictions.
- Add durable audit history, account-level manual-send counting, and externally verified API/webhook integrations before matching the breadth of Linked Helper or HeyReach.
