-- Engine safety: follow-up backoff, send timestamps, user timezone, and hot-path indexes.
-- Additive only: new nullable/defaulted columns and non-unique indexes, safe on existing data.

ALTER TABLE "User" ADD COLUMN "timezone" TEXT;

ALTER TABLE "ConnectionRequest" ADD COLUMN "sentAt" TIMESTAMP(3);

ALTER TABLE "CampaignProspect" ADD COLUMN "followUpAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "CampaignProspect" ADD COLUMN "followUpNextAt" TIMESTAMP(3);

CREATE INDEX "Job_status_idx" ON "Job"("status");
CREATE INDEX "Job_userId_status_idx" ON "Job"("userId", "status");

CREATE INDEX "Campaign_userId_status_idx" ON "Campaign"("userId", "status");
CREATE INDEX "Campaign_accountId_status_idx" ON "Campaign"("accountId", "status");

CREATE INDEX "CampaignProspect_campaignId_status_idx" ON "CampaignProspect"("campaignId", "status");
CREATE INDEX "CampaignProspect_campaignId_sentAt_idx" ON "CampaignProspect"("campaignId", "sentAt");
CREATE INDEX "CampaignProspect_status_lastVerifiedAt_idx" ON "CampaignProspect"("status", "lastVerifiedAt");

CREATE INDEX "Notification_userId_read_createdAt_idx" ON "Notification"("userId", "read", "createdAt");
