-- Engagement autopilot: feed likes/comments and re-engagement of quiet conversations.

ALTER TABLE "CommentSuggestion" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'REPLY';
ALTER TABLE "CommentSuggestion" ADD COLUMN "engagedPostId" TEXT;
ALTER TABLE "CommentSuggestion" ADD COLUMN "sentAt" TIMESTAMP(3);
CREATE INDEX "CommentSuggestion_userId_kind_status_idx" ON "CommentSuggestion"("userId", "kind", "status");

ALTER TABLE "SuggestedReply" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'REPLY';
ALTER TABLE "SuggestedReply" ADD COLUMN "lastActivityAt" TIMESTAMP(3);
ALTER TABLE "SuggestedReply" ADD COLUMN "personProfileUrl" TEXT;
CREATE INDEX "SuggestedReply_userId_kind_status_idx" ON "SuggestedReply"("userId", "kind", "status");

CREATE TABLE "EngagementSettings" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "feedEnabled" BOOLEAN NOT NULL DEFAULT false,
    "feedLikesEnabled" BOOLEAN NOT NULL DEFAULT true,
    "feedCommentMode" TEXT NOT NULL DEFAULT 'DRAFT',
    "feedKeywords" TEXT NOT NULL DEFAULT '',
    "feedUseHomeFeed" BOOLEAN NOT NULL DEFAULT true,
    "competitors" TEXT NOT NULL DEFAULT '',
    "minRelevance" INTEGER NOT NULL DEFAULT 70,
    "maxPostAgeDays" INTEGER NOT NULL DEFAULT 14,
    "dailyLikeLimit" INTEGER NOT NULL DEFAULT 25,
    "dailyCommentLimit" INTEGER NOT NULL DEFAULT 8,
    "reengageEnabled" BOOLEAN NOT NULL DEFAULT false,
    "reengageMode" TEXT NOT NULL DEFAULT 'DRAFT',
    "reengageSilentDays" INTEGER NOT NULL DEFAULT 30,
    "reengageCooldownDays" INTEGER NOT NULL DEFAULT 90,
    "dailyReengageLimit" INTEGER NOT NULL DEFAULT 10,
    "reengageScanLimit" INTEGER NOT NULL DEFAULT 40,
    "keywordCursor" INTEGER NOT NULL DEFAULT 0,
    "lastFeedRunAt" TIMESTAMP(3),
    "lastReengageRunAt" TIMESTAMP(3),
    "pausedUntil" TIMESTAMP(3),
    "pauseReason" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EngagementSettings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "EngagementSettings_userId_key" ON "EngagementSettings"("userId");
ALTER TABLE "EngagementSettings" ADD CONSTRAINT "EngagementSettings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "EngagedPost" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "postUrn" TEXT NOT NULL,
    "postUrl" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "authorUrl" TEXT,
    "authorHeadline" TEXT,
    "excerpt" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "relevance" INTEGER,
    "reason" TEXT,
    "topicMatch" TEXT,
    "action" TEXT NOT NULL,
    "skipReason" TEXT,
    "likedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EngagedPost_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "EngagedPost_userId_postUrn_key" ON "EngagedPost"("userId", "postUrn");
CREATE INDEX "EngagedPost_userId_createdAt_idx" ON "EngagedPost"("userId", "createdAt");
CREATE INDEX "EngagedPost_userId_likedAt_idx" ON "EngagedPost"("userId", "likedAt");
ALTER TABLE "EngagedPost" ADD CONSTRAINT "EngagedPost_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ReengagementContact" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "threadUrl" TEXT NOT NULL,
    "personName" TEXT NOT NULL,
    "profileUrl" TEXT,
    "lastActivityAt" TIMESTAMP(3),
    "lastFromThem" BOOLEAN,
    "verdict" TEXT NOT NULL,
    "reason" TEXT,
    "currentRole" TEXT,
    "currentCompany" TEXT,
    "draftId" TEXT,
    "contactedAt" TIMESTAMP(3),
    "nextEligibleAt" TIMESTAMP(3),
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReengagementContact_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ReengagementContact_userId_threadUrl_key" ON "ReengagementContact"("userId", "threadUrl");
CREATE INDEX "ReengagementContact_userId_nextEligibleAt_idx" ON "ReengagementContact"("userId", "nextEligibleAt");
CREATE INDEX "ReengagementContact_userId_contactedAt_idx" ON "ReengagementContact"("userId", "contactedAt");
ALTER TABLE "ReengagementContact" ADD CONSTRAINT "ReengagementContact_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
