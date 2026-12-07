-- Data fix: Co-Pilot auto-replies were recorded as APPROVED after they had already been sent
-- on LinkedIn, so the Inbox showed them as "not sent" and could send them a second time.
-- Mark those rows REPLIED. Skips anything genuinely queued right now (an open SEND_REPLY job)
-- and users on the n8n engine, where APPROVED still means "waiting for the webhook".
UPDATE "SuggestedReply" s
SET "status" = 'REPLIED'
WHERE s."status" = 'APPROVED'
  AND s."createdAt" < NOW() - INTERVAL '1 hour'
  AND NOT EXISTS (
    SELECT 1 FROM "AutopilotConfig" a
    WHERE a."userId" = s."userId" AND a."automationEngine" = 'N8N'
  )
  AND NOT EXISTS (
    SELECT 1 FROM "Job" j
    WHERE j."type" = 'SEND_REPLY'
      AND j."status" IN ('PENDING', 'PROCESSING')
      AND j."payload" LIKE '%' || s."id" || '%'
  );
