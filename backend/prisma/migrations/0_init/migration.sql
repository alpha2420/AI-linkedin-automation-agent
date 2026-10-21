-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "linkedinId" TEXT,
    "linkedinAccessToken" TEXT,
    "linkedinTokenExpiry" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutopilotConfig" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "activeHoursStart" INTEGER NOT NULL DEFAULT 8,
    "activeHoursEnd" INTEGER NOT NULL DEFAULT 22,
    "autoPostEnabled" BOOLEAN NOT NULL DEFAULT false,
    "autoPostIntervalHours" INTEGER NOT NULL DEFAULT 8,
    "autoCommentReplyEnabled" BOOLEAN NOT NULL DEFAULT false,
    "commentReplySentimentFilter" TEXT NOT NULL DEFAULT 'Positive,Question',
    "commentReplyDelayMins" INTEGER NOT NULL DEFAULT 5,
    "postsPerDay" INTEGER NOT NULL DEFAULT 3,
    "postingFrequency" TEXT NOT NULL DEFAULT 'daily',
    "allowedWeekDays" TEXT NOT NULL DEFAULT '1,3,5',
    "allowedMonthDay" INTEGER NOT NULL DEFAULT 1,
    "automationEngine" TEXT NOT NULL DEFAULT 'LOCAL',
    "n8nPublishPostWebhook" TEXT,
    "n8nSendConnectionWebhook" TEXT,
    "n8nReplyMessageWebhook" TEXT,
    "n8nReplyCommentWebhook" TEXT,
    "n8nQualifiedLeadWebhook" TEXT,
    "prospectingEnabled" BOOLEAN NOT NULL DEFAULT false,
    "prospectingSourcePostUrl" TEXT,
    "prospectingDailyLimit" INTEGER NOT NULL DEFAULT 10,
    "prospectingFollowUpDelayDays" INTEGER NOT NULL DEFAULT 2,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutopilotConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AIMemory" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "jobTitle" TEXT,
    "companyName" TEXT,
    "industry" TEXT,
    "location" TEXT,
    "companyDesc" TEXT,
    "products" TEXT,
    "services" TEXT,
    "targetAudience" TEXT,
    "website" TEXT,
    "brandVoice" TEXT,
    "goals" TEXT,
    "writingStyle" TEXT,
    "preferredCTA" TEXT,
    "preferredTone" TEXT,
    "avoidTopics" TEXT,
    "knowledgeBase" TEXT,
    "schedulingLink" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AIMemory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScheduledPost" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "linkedInAccountId" TEXT,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "imageUrl" TEXT,
    "scheduledTime" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "reviewStatus" TEXT NOT NULL DEFAULT 'APPROVED',
    "reviewNote" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewedBy" TEXT,
    "publishedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "publishAttempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "likes" INTEGER NOT NULL DEFAULT 0,
    "comments" INTEGER NOT NULL DEFAULT 0,
    "shares" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ScheduledPost_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SuggestedReply" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "linkedinUrl" TEXT,
    "senderName" TEXT NOT NULL,
    "conversationText" TEXT NOT NULL,
    "replyCategory" TEXT NOT NULL,
    "suggestedText" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "crmReviewStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "conversationStatus" TEXT NOT NULL DEFAULT 'ACTIVE',
    "qualificationStatus" TEXT NOT NULL DEFAULT 'POTENTIAL',
    "summary" TEXT,
    "followUpAction" TEXT,
    "company" TEXT,
    "industry" TEXT,
    "meetingIntentDetected" BOOLEAN NOT NULL DEFAULT false,
    "linkedInAccountId" TEXT,

    CONSTRAINT "SuggestedReply_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmImport" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "accountId" TEXT,
    "totalRows" INTEGER NOT NULL,
    "importedCount" INTEGER NOT NULL DEFAULT 0,
    "duplicateCount" INTEGER NOT NULL DEFAULT 0,
    "invalidCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmLead" (
    "id" TEXT NOT NULL,
    "importId" TEXT,
    "ownerUserId" TEXT NOT NULL,
    "accountId" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "firstName" TEXT,
    "lastName" TEXT,
    "fullName" TEXT,
    "company" TEXT,
    "jobTitle" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "linkedinUrl" TEXT,
    "city" TEXT,
    "state" TEXT,
    "country" TEXT,
    "zipcode" TEXT,
    "website" TEXT,
    "industry" TEXT,
    "source" TEXT,
    "rawData" TEXT,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmLead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdminActivity" (
    "id" TEXT NOT NULL,
    "accountId" TEXT,
    "leadId" TEXT,
    "campaignId" TEXT,
    "type" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminActivity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommentSuggestion" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "postUrl" TEXT,
    "commenterName" TEXT NOT NULL,
    "commentText" TEXT NOT NULL,
    "sentiment" TEXT NOT NULL,
    "suggestedReply" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isHighValue" BOOLEAN NOT NULL DEFAULT false,
    "company" TEXT,
    "role" TEXT,
    "explanation" TEXT,

    CONSTRAINT "CommentSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConnectionRequest" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "title" TEXT,
    "company" TEXT,
    "message" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "linkedinUrl" TEXT,
    "lastVerifiedAt" TIMESTAMP(3),
    "acceptedAt" TIMESTAMP(3),

    CONSTRAINT "ConnectionRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Prospect" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "linkedinUrl" TEXT NOT NULL,
    "sourcePostUrl" TEXT,
    "discoveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "name" TEXT,
    "headline" TEXT,
    "currentTitle" TEXT,
    "currentCompany" TEXT,
    "aboutText" TEXT,
    "qualification" TEXT NOT NULL DEFAULT 'PENDING',
    "qualificationReason" TEXT,
    "connectMessage" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DISCOVERED',
    "sentAt" TIMESTAMP(3),
    "acceptedAt" TIMESTAMP(3),
    "lastVerifiedAt" TIMESTAMP(3),
    "errorMessage" TEXT,
    "followUpMessage" TEXT,
    "followUpSentAt" TIMESTAMP(3),
    "followUpError" TEXT,
    "meetingIntentDetected" BOOLEAN NOT NULL DEFAULT false,
    "meetingLinkSentAt" TIMESTAMP(3),
    "crmSyncStatus" TEXT NOT NULL DEFAULT 'NOT_SYNCED',
    "crmSyncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Prospect_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SessionSummary" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "summaryText" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SessionSummary_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "actionType" TEXT NOT NULL,
    "details" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnalyticsLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Job" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "type" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "result" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkerHeartbeat" (
    "id" TEXT NOT NULL DEFAULT 'queue-worker',
    "startedAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkerHeartbeat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Campaign" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "dailyLimit" INTEGER NOT NULL DEFAULT 15,
    "workingDays" TEXT NOT NULL DEFAULT 'Mon,Tue,Wed,Thu,Fri',
    "workingHours" TEXT NOT NULL DEFAULT '09:00-17:00',
    "randomDelay" INTEGER NOT NULL DEFAULT 60,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "maxPending" INTEGER NOT NULL DEFAULT 100,
    "messageOption" TEXT NOT NULL DEFAULT 'NONE',
    "messageTemplate" TEXT,
    "followUpEnabled" BOOLEAN NOT NULL DEFAULT false,
    "followUpDelayDays" INTEGER NOT NULL DEFAULT 3,
    "followUpOption" TEXT NOT NULL DEFAULT 'NONE',
    "followUpTemplate" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Campaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignProspect" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "crmLeadId" TEXT,
    "linkedinUrl" TEXT NOT NULL,
    "firstName" TEXT,
    "lastName" TEXT,
    "company" TEXT,
    "jobTitle" TEXT,
    "email" TEXT,
    "location" TEXT,
    "customFields" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "personalizedMessage" TEXT,
    "errorMessage" TEXT,
    "sentAt" TIMESTAMP(3),
    "acceptedAt" TIMESTAMP(3),
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "lastAttempt" TIMESTAMP(3),
    "reason" TEXT,
    "followUpMessage" TEXT,
    "followUpSentAt" TIMESTAMP(3),
    "followUpError" TEXT,
    "lastVerifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignProspect_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LinkedInAccount" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DISCONNECTED',
    "companyName" TEXT,
    "companyLinkedinUrl" TEXT,
    "companyWorkspaceActive" BOOLEAN NOT NULL DEFAULT false,
    "cookiesJson" TEXT,
    "dailyLimit" INTEGER NOT NULL DEFAULT 15,
    "workingDays" TEXT NOT NULL DEFAULT 'Mon,Tue,Wed,Thu,Fri',
    "workingHours" TEXT NOT NULL DEFAULT '09:00-17:00',
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LinkedInAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountPublishingConfig" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "postsPerDay" INTEGER NOT NULL DEFAULT 3,
    "postingFrequency" TEXT NOT NULL DEFAULT 'daily',
    "allowedWeekDays" TEXT NOT NULL DEFAULT '1,3,5',
    "allowedMonthDay" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountPublishingConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountAiPersona" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "jobTitle" TEXT,
    "companyName" TEXT,
    "industry" TEXT,
    "location" TEXT,
    "companyDesc" TEXT,
    "products" TEXT,
    "services" TEXT,
    "targetAudience" TEXT,
    "website" TEXT,
    "brandVoice" TEXT,
    "goals" TEXT,
    "writingStyle" TEXT,
    "preferredCTA" TEXT,
    "preferredTone" TEXT,
    "avoidTopics" TEXT,
    "knowledgeBase" TEXT,
    "schedulingLink" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountAiPersona_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountContentItem" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "scheduledFor" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountContentItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountChatAutomation" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "lastRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountChatAutomation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutreachEvent" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "prospectId" TEXT,
    "type" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutreachEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "campaignId" TEXT,
    "prospectId" TEXT,
    "action" TEXT NOT NULL,
    "ip" TEXT,
    "browserVersion" TEXT,
    "executorVersion" TEXT,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "campaignId" TEXT,
    "type" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "AutopilotConfig_userId_key" ON "AutopilotConfig"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "AIMemory_userId_key" ON "AIMemory"("userId");

-- CreateIndex
CREATE INDEX "ScheduledPost_linkedInAccountId_status_scheduledTime_idx" ON "ScheduledPost"("linkedInAccountId", "status", "scheduledTime");

-- CreateIndex
CREATE INDEX "SuggestedReply_linkedInAccountId_createdAt_idx" ON "SuggestedReply"("linkedInAccountId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmLead_dedupeKey_key" ON "CrmLead"("dedupeKey");

-- CreateIndex
CREATE INDEX "CrmLead_ownerUserId_accountId_status_idx" ON "CrmLead"("ownerUserId", "accountId", "status");

-- CreateIndex
CREATE INDEX "CrmLead_linkedinUrl_idx" ON "CrmLead"("linkedinUrl");

-- CreateIndex
CREATE INDEX "AdminActivity_createdAt_idx" ON "AdminActivity"("createdAt");

-- CreateIndex
CREATE INDEX "AdminActivity_accountId_createdAt_idx" ON "AdminActivity"("accountId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Prospect_userId_linkedinUrl_key" ON "Prospect"("userId", "linkedinUrl");

-- CreateIndex
CREATE INDEX "CampaignProspect_crmLeadId_idx" ON "CampaignProspect"("crmLeadId");

-- CreateIndex
CREATE UNIQUE INDEX "AccountPublishingConfig_accountId_key" ON "AccountPublishingConfig"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "AccountAiPersona_accountId_key" ON "AccountAiPersona"("accountId");

-- CreateIndex
CREATE INDEX "AccountContentItem_accountId_status_updatedAt_idx" ON "AccountContentItem"("accountId", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "AccountContentItem_accountId_scheduledFor_idx" ON "AccountContentItem"("accountId", "scheduledFor");

-- CreateIndex
CREATE UNIQUE INDEX "AccountChatAutomation_accountId_key" ON "AccountChatAutomation"("accountId");

-- AddForeignKey
ALTER TABLE "AutopilotConfig" ADD CONSTRAINT "AutopilotConfig_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIMemory" ADD CONSTRAINT "AIMemory_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledPost" ADD CONSTRAINT "ScheduledPost_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledPost" ADD CONSTRAINT "ScheduledPost_linkedInAccountId_fkey" FOREIGN KEY ("linkedInAccountId") REFERENCES "LinkedInAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SuggestedReply" ADD CONSTRAINT "SuggestedReply_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmLead" ADD CONSTRAINT "CrmLead_importId_fkey" FOREIGN KEY ("importId") REFERENCES "CrmImport"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommentSuggestion" ADD CONSTRAINT "CommentSuggestion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConnectionRequest" ADD CONSTRAINT "ConnectionRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Prospect" ADD CONSTRAINT "Prospect_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionSummary" ADD CONSTRAINT "SessionSummary_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnalyticsLog" ADD CONSTRAINT "AnalyticsLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "LinkedInAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignProspect" ADD CONSTRAINT "CampaignProspect_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignProspect" ADD CONSTRAINT "CampaignProspect_crmLeadId_fkey" FOREIGN KEY ("crmLeadId") REFERENCES "CrmLead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LinkedInAccount" ADD CONSTRAINT "LinkedInAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountPublishingConfig" ADD CONSTRAINT "AccountPublishingConfig_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "LinkedInAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountAiPersona" ADD CONSTRAINT "AccountAiPersona_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "LinkedInAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountContentItem" ADD CONSTRAINT "AccountContentItem_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "LinkedInAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountChatAutomation" ADD CONSTRAINT "AccountChatAutomation_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "LinkedInAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutreachEvent" ADD CONSTRAINT "OutreachEvent_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
