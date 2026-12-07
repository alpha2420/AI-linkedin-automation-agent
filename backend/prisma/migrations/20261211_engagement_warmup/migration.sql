ALTER TABLE "Campaign" ADD COLUMN "warmUpEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Campaign" ADD COLUMN "warmUpWaitHours" INTEGER NOT NULL DEFAULT 24;
ALTER TABLE "CampaignProspect" ADD COLUMN "warmedAt" TIMESTAMP(3);
ALTER TABLE "CampaignProspect" ADD COLUMN "warmUpResult" TEXT;
ALTER TABLE "ScheduledPost" ADD COLUMN "linkedinUrn" TEXT;
ALTER TABLE "ScheduledPost" ADD COLUMN "statsSyncedAt" TIMESTAMP(3);
