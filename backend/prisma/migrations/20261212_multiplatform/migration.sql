-- Multi-platform posting: connections, per-platform targets, video on posts.

ALTER TABLE "ScheduledPost" ADD COLUMN "videoUrl" TEXT;
ALTER TABLE "ScheduledPost" ADD COLUMN "mediaType" TEXT NOT NULL DEFAULT 'NONE';

CREATE TABLE "PlatformConnection" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "publicConfig" TEXT NOT NULL DEFAULT '{}',
    "secret" TEXT NOT NULL,
    "secretHint" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "lastError" TEXT,
    "lastCheckedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PlatformConnection_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PlatformConnection_userId_platform_idx" ON "PlatformConnection"("userId", "platform");
ALTER TABLE "PlatformConnection" ADD CONSTRAINT "PlatformConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PostTarget" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "connectionId" TEXT,
    "contentOverride" TEXT,
    "scheduledTime" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "lastError" TEXT,
    "externalId" TEXT,
    "externalUrl" TEXT,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PostTarget_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PostTarget_postId_platform_connectionId_key" ON "PostTarget"("postId", "platform", "connectionId");
CREATE INDEX "PostTarget_status_scheduledTime_idx" ON "PostTarget"("status", "scheduledTime");
CREATE INDEX "PostTarget_postId_idx" ON "PostTarget"("postId");
ALTER TABLE "PostTarget" ADD CONSTRAINT "PostTarget_postId_fkey" FOREIGN KEY ("postId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PostTarget" ADD CONSTRAINT "PostTarget_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "PlatformConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Existing personal-calendar posts get one LinkedIn target with the same state, so they show a
-- LinkedIn chip and keep publishing (now through the target dispatcher). PROCESSING posts are
-- left on the legacy path so an in-flight publish is never handed to a second publisher.
-- Managed-account (workspace) posts stay LinkedIn-only on their unchanged path.
INSERT INTO "PostTarget" ("id", "postId", "platform", "connectionId", "scheduledTime", "status", "lastError", "publishedAt", "createdAt", "updatedAt")
SELECT
    md5(random()::text || clock_timestamp()::text || p."id"),
    p."id", 'LINKEDIN', NULL, p."scheduledTime",
    CASE WHEN p."status" IN ('DRAFT', 'SCHEDULED', 'PUBLISHED', 'FAILED', 'MISSED') THEN p."status" ELSE 'FAILED' END,
    p."lastError", p."publishedAt", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "ScheduledPost" p
WHERE p."linkedInAccountId" IS NULL AND p."status" <> 'PROCESSING';

UPDATE "ScheduledPost" SET "mediaType" = CASE
    WHEN "imageUrl" IS NULL THEN 'NONE'
    WHEN lower("imageUrl") LIKE '%.pdf' THEN 'DOCUMENT'
    ELSE 'IMAGE' END;
