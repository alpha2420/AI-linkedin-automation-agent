import { clampWarmUpWaitHours } from '../services/linkedin/engagement';
import { createHash } from 'crypto';
import { saveOwnedUpload } from '../services/uploadMedia';
import { PostImageError, savePostImage } from '../services/postImageUpload';
import { parseBulkIds } from '../services/postBulk';
import { Router, Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../db';
import { authenticateToken, AuthenticatedRequest } from './auth';
import { requireAdmin } from '../services/adminAccess';
import { queueJob } from '../queue/queue';
import { getBrowserStatus } from '../services/automation';
import { updateAccountChatAutomation } from '../services/accountChatAutomation';
import { companyWorkspaceBlocker, normalizeCompanyPageUrl } from '../services/companyWorkspace';
import { accountPostCreateState, isApprovedAccountPost, scheduleAfterApproval } from '../services/accountPublishing';
import { PROXY_PASSWORD, PROXY_SERVER, PROXY_USERNAME } from '../services/automationConfig';
import { accountReadiness, classifyWorkerHealth } from '../services/operationsHealth';
import { addCampaignLog, broadcastCampaignUpdates, campaignDeletionBlocker } from '../services/campaignRunner';
import { reconcileInvitation, type InvitationDecision } from '../services/invitationReconciliation';
import { normalizeLinkedinProfileUrl } from '../services/linkedinProfileUrl';
import { cookieImportAvailable, discardLinkedinCookies, parseLinkedinCookies, storeLinkedinCookies } from '../services/linkedinCookieImport';
import { authRateLimit } from '../services/authRateLimit';
import { changeCampaignStatus } from '../services/admin/campaignStatus';
import { buildAttentionReport } from '../services/admin/attention';
import { buildSettingsStatus } from '../services/admin/settingsStatus';
import { activityCsv, dayAfter, formatDay, loadActivity, parseDay } from '../services/admin/activity';
import { emergencyStop, validateEmergencyStop } from '../services/admin/emergencyStop';
import { globalSearch, parseSearchQuery } from '../services/admin/search';

const router = Router();
router.use(authenticateToken, requireAdmin);

const MIN_DAILY_LIMIT = 1;
const MAX_DAILY_LIMIT = 25;
const ACCOUNT_STATUSES = new Set(['CONNECTED', 'DISCONNECTED', 'PAUSED', 'ARCHIVED']);
const HOURS_PATTERN = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;
const MAX_IMPORT_ROWS = 10_000;
const MIN_RANDOM_DELAY_SECONDS = 45;
const MAX_RANDOM_DELAY_SECONDS = 900;
const COMPANY_CONTENT_STATUSES = new Set(['DRAFT', 'READY', 'ARCHIVED']);
const PUBLISHING_POST_STATUSES = new Set(['DRAFT', 'SCHEDULED']);
const PUBLISHING_FREQUENCIES = new Set(['daily', 'weekly', 'monthly']);
const COMPANY_PERSONA_FIELDS = [
  'jobTitle', 'companyName', 'industry', 'location', 'companyDesc', 'products', 'services',
  'targetAudience', 'website', 'brandVoice', 'goals', 'writingStyle', 'preferredCTA',
  'preferredTone', 'avoidTopics', 'knowledgeBase', 'schedulingLink'
] as const;

const clampDailyLimit = (value: unknown) => {
  const numeric = Number(value);
  const fallback = 15;
  return Math.min(Math.max(Number.isFinite(numeric) ? Math.round(numeric) : fallback, MIN_DAILY_LIMIT), MAX_DAILY_LIMIT);
};

const clamp = (value: unknown, min: number, max: number, fallback: number) => {
  const numeric = Number(value);
  return Math.min(Math.max(Number.isFinite(numeric) ? Math.round(numeric) : fallback, min), max);
};

const asText = (value: unknown, max = 2_000): string | null => {
  if (value === undefined || value === null) return null;
  const text = String(value).trim().replace(/\s+/g, ' ');
  return text ? text.slice(0, max) : null;
};

// Preserve paragraphs in company context and content drafts. These values are stored locally
// only; no route here posts them to LinkedIn.
const asLongText = (value: unknown, max = 12_000): string | null => {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text ? text.slice(0, max) : null;
};

const companyContentStatus = (value: unknown): string | null => {
  const status = asText(value, 20)?.toUpperCase();
  return status && COMPANY_CONTENT_STATUSES.has(status) ? status : null;
};

const publishingPostStatus = (value: unknown): string | null => {
  const status = asText(value, 20)?.toUpperCase();
  return status && PUBLISHING_POST_STATUSES.has(status) ? status : null;
};

const publishingDate = (value: unknown): Date | null => {
  const date = new Date(String(value || ''));
  return Number.isNaN(date.getTime()) ? null : date;
};

const publishingConfigPayload = (body: Record<string, unknown> = {}) => {
  const postingFrequency = asText(body.postingFrequency, 20)?.toLowerCase() || 'daily';
  return {
    postsPerDay: clamp(body.postsPerDay, 1, 10, 3),
    postingFrequency: PUBLISHING_FREQUENCIES.has(postingFrequency) ? postingFrequency : 'daily',
    allowedWeekDays: asText(body.allowedWeekDays, 30) || '1,3,5',
    allowedMonthDay: clamp(body.allowedMonthDay, 1, 31, 1)
  };
};

// Legacy Company Content Calendar items remain available for existing records. New account
// workspaces use the account-scoped ScheduledPost calendar below so content can be published.
const companyScheduledFor = (value: unknown): Date | null | undefined => {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? undefined : date;
};

const companyPersonaPayload = (body: Record<string, unknown> = {}) => {
  const payload: Record<string, string | null> = {};
  for (const field of COMPANY_PERSONA_FIELDS) {
    if (body[field] === undefined) continue;
    payload[field] = asLongText(body[field], field === 'knowledgeBase' ? 12_000 : 2_000);
  }
  return payload;
};

const normalizeLinkedinUrl = (value: unknown): string | null => {
  const raw = asText(value, 1_000);
  if (!raw) return null;
  try {
    const url = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
    if (!/(^|\.)linkedin\.com$/i.test(url.hostname) || !/^\/in\//i.test(url.pathname)) return null;
    return `https://www.linkedin.com${url.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return null;
  }
};

const leadKey = (lead: Record<string, unknown>) => {
  const linkedinUrl = normalizeLinkedinUrl(lead.linkedinUrl);
  if (linkedinUrl) return `linkedin:${linkedinUrl}`;
  const email = asText(lead.email)?.toLowerCase();
  if (email) return `email:${email}`;
  const identity = [lead.firstName, lead.lastName, lead.fullName, lead.company, lead.phone, lead.city]
    .map((value) => asText(value)?.toLowerCase() || '')
    .join('|');
  return `identity:${createHash('sha256').update(identity).digest('hex')}`;
};

const countStatuses = (prospects: Array<{ status: string }>) => prospects.reduce((counts: Record<string, number>, prospect) => {
  counts[prospect.status] = (counts[prospect.status] || 0) + 1;
  return counts;
}, {});

// Queue and browser errors can include a request URL. Admins need the useful message, but the
// operations dashboard must never become a route for exposing an access token or proxy password.
const safeOperationsMessage = (value: string | null | undefined) => (value || '')
  .replace(/(bearer\s+)[^\s]+/gi, '$1[redacted]')
  .replace(/([?&](?:access_token|token|password|secret)=)[^&\s]+/gi, '$1[redacted]')
  .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[redacted]@');

async function groupedProspectCounts() {
  const groups = await prisma.campaignProspect.groupBy({ by: ['campaignId', 'status'], _count: { _all: true } });
  const counts = new Map<string, Record<string, number>>();
  for (const group of groups) {
    const current = counts.get(group.campaignId) || {};
    current[group.status] = group._count._all;
    counts.set(group.campaignId, current);
  }
  return counts;
}

async function accountSnapshot(account: any, grouped?: Map<string, Record<string, number>>) {
  let browser = { status: 'CLOSED' } as any;
  try {
    browser = await getBrowserStatus(account.userId, account.id);
  } catch {
    // A status lookup must not prevent the admin from managing the account. This can happen
    // for a stale profile directory or an account that was just archived.
  }

  const campaigns = account.campaigns.map((campaign: any) => {
    const counts = grouped?.get(campaign.id) || (campaign.prospects || []).reduce((result: Record<string, number>, prospect: any) => {
      result[prospect.status] = (result[prospect.status] || 0) + 1;
      return result;
    }, {});
    return {
      id: campaign.id,
      name: campaign.name,
      status: campaign.status,
      dailyLimit: campaign.dailyLimit,
      totalProspects: Object.values(counts).reduce((total: number, count) => total + Number(count), 0),
      invited: counts.INVITED || 0,
      pending: counts.PENDING || 0,
      processing: counts.PROCESSING || 0,
      failed: counts.FAILED || 0,
      skipped: counts.SKIPPED || 0,
      reviewRequired: counts.REVIEW_REQUIRED || 0,
      accepted: counts.ACCEPTED || 0
    };
  });

  return {
    id: account.id,
    name: account.name,
    username: account.username,
    status: account.status,
    companyName: account.companyName,
    companyLinkedinUrl: account.companyLinkedinUrl,
    companyWorkspaceActive: account.companyWorkspaceActive,
    dailyLimit: account.dailyLimit,
    workingDays: account.workingDays,
    workingHours: account.workingHours,
    timezone: account.timezone,
    chatAutomation: account.chatAutomation ? {
      enabled: account.chatAutomation.enabled,
      lastRunAt: account.chatAutomation.lastRunAt
    } : { enabled: false, lastRunAt: null },
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    owner: account.user,
    browser,
    campaigns
  };
}

// The console intentionally never returns cookies, profile paths, proxy credentials, or any
// LinkedIn password. Login happens manually in each isolated browser profile.
router.get('/accounts', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const [users, accounts, unassignedCampaigns, prospectCounts] = await Promise.all([
      prisma.user.findMany({ select: { id: true, name: true, email: true }, orderBy: { email: 'asc' } }),
      prisma.linkedInAccount.findMany({
        include: {
          user: { select: { id: true, name: true, email: true } },
          campaigns: { select: { id: true, name: true, status: true, dailyLimit: true } },
          chatAutomation: { select: { enabled: true, lastRunAt: true } }
        },
        orderBy: [{ user: { email: 'asc' } }, { createdAt: 'asc' }, { id: 'asc' }]
      }),
      prisma.campaign.findMany({
        where: { accountId: null },
        select: { id: true, userId: true, name: true, status: true, dailyLimit: true, createdAt: true },
        orderBy: { createdAt: 'desc' }
      }),
      groupedProspectCounts()
    ]);

    return res.json({ users, accounts: await Promise.all(accounts.map(account => accountSnapshot(account, prospectCounts))), unassignedCampaigns });
  } catch (error: any) {
    console.error('Admin account listing error:', error);
    return res.status(500).json({ error: error.message || 'Failed to load managed accounts.' });
  }
});

// Read-only operations report. It deliberately reports configuration and liveness only: proxy
// credentials, session cookies, profile directories, and LinkedIn passwords never leave the
// server. This is the dashboard used to decide whether it is safe to start an account campaign.
router.get('/operations/health', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const now = new Date();
    const lastDay = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const [accounts, heartbeat, queueGroups, oldestPending, oldestProcessing, recentFailures, failedLastDay, prospectCounts, failedProspects] = await Promise.all([
      prisma.linkedInAccount.findMany({
        include: {
          user: { select: { id: true, name: true, email: true } },
          campaigns: { select: { id: true, name: true, status: true, dailyLimit: true } },
          chatAutomation: { select: { enabled: true, lastRunAt: true } }
        },
        orderBy: [{ user: { email: 'asc' } }, { createdAt: 'asc' }, { id: 'asc' }]
      }),
      prisma.workerHeartbeat.findUnique({ where: { id: 'queue-worker' } }),
      prisma.job.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.job.findFirst({ where: { status: 'PENDING' }, select: { createdAt: true }, orderBy: { createdAt: 'asc' } }),
      prisma.job.findFirst({ where: { status: 'PROCESSING' }, select: { updatedAt: true }, orderBy: { updatedAt: 'asc' } }),
      prisma.job.findMany({ where: { status: 'FAILED', updatedAt: { gte: lastDay } }, select: { id: true, type: true, error: true, updatedAt: true }, orderBy: { updatedAt: 'desc' }, take: 8 }),
      prisma.job.count({ where: { status: 'FAILED', updatedAt: { gte: lastDay } } }),
      groupedProspectCounts(),
      prisma.campaignProspect.findMany({ where: { status: 'FAILED' }, select: { campaignId: true, reason: true, errorMessage: true }, orderBy: { lastAttempt: 'desc' }, take: 500 })
    ]);
    const queueCounts = queueGroups.reduce((counts, group) => ({ ...counts, [group.status]: group._count._all }), {} as Record<string, number>);
    const workerStatus = classifyWorkerHealth(heartbeat?.updatedAt, now);
    const snapshots = await Promise.all(accounts.map(account => accountSnapshot(account, prospectCounts)));
    const campaignAccounts = new Map(accounts.flatMap(account => account.campaigns.map(campaign => [campaign.id, account.id] as const)));
    const accountHealth = snapshots.map((account) => {
      const runningCampaigns = account.campaigns.filter((campaign: any) => campaign.status === 'RUNNING').length;
      const failedProspectCount = account.campaigns.reduce((count: number, campaign: any) => count + (campaign.failed || 0), 0);
      const reviewRequiredProspects = account.campaigns.reduce((count: number, campaign: any) => count + (campaign.reviewRequired || 0), 0);
      const readiness = accountReadiness({
        accountStatus: account.status,
        browserStatus: account.browser.status,
        loggedIn: account.browser.loggedIn,
        loginCheckAvailable: account.browser.loginCheckAvailable,
        companyWorkspaceActive: account.companyWorkspaceActive,
        runningCampaigns,
        failedProspects: failedProspectCount,
        reviewRequiredProspects
      });
      const failures = failedProspects.filter(prospect => campaignAccounts.get(prospect.campaignId) === account.id)
        .map((prospect) => safeOperationsMessage(prospect.errorMessage || prospect.reason))
        .filter((message, index, rows) => Boolean(message) && rows.indexOf(message) === index)
        .slice(0, 3) || [];
      return { ...account, readiness, failures };
    });

    const warnings: string[] = [];
    if (workerStatus !== 'HEALTHY') warnings.push(workerStatus === 'OFFLINE' ? 'The queue worker has not reported a heartbeat yet.' : 'The queue worker heartbeat is stale. Check the worker container.');
    if ((queueCounts.PENDING || 0) && oldestPending && now.getTime() - oldestPending.createdAt.getTime() > 2 * 60 * 1000) warnings.push('Queued work has been waiting for more than two minutes.');
    if ((queueCounts.PROCESSING || 0) && oldestProcessing && now.getTime() - oldestProcessing.updatedAt.getTime() > 10 * 60 * 1000) warnings.push('A job has been processing for more than ten minutes.');
    if (!PROXY_SERVER) warnings.push('No proxy is configured for automation browsers.');

    return res.json({
      generatedAt: now,
      worker: { status: workerStatus, startedAt: heartbeat?.startedAt || null, lastHeartbeatAt: heartbeat?.updatedAt || null },
      queue: { pending: queueCounts.PENDING || 0, processing: queueCounts.PROCESSING || 0, failedLast24Hours: failedLastDay, oldestPendingAt: oldestPending?.createdAt || null, oldestProcessingAt: oldestProcessing?.updatedAt || null },
      proxy: { configured: Boolean(PROXY_SERVER), authenticationConfigured: Boolean(PROXY_USERNAME && PROXY_PASSWORD) },
      warnings,
      failures: recentFailures.map((failure) => ({ ...failure, error: safeOperationsMessage(failure.error) || null })),
      accounts: accountHealth
    });
  } catch (error: any) {
    console.error('Admin operations health error:', error);
    return res.status(500).json({ error: error.message || 'Failed to load operations health.' });
  }
});

router.post('/accounts', async (req: AuthenticatedRequest, res: Response) => {
  const { userId, name, username, dailyLimit, workingDays, workingHours, timezone, companyName, companyLinkedinUrl } = req.body || {};
  const safeName = typeof name === 'string' ? name.trim() : '';
  const safeUsername = typeof username === 'string' ? username.trim() : '';
  if (!userId || !safeName || !safeUsername) {
    return res.status(400).json({ error: 'Owner, account name, and LinkedIn login email are required.' });
  }
  if (workingHours && !HOURS_PATTERN.test(workingHours)) {
    return res.status(400).json({ error: 'Working hours must use HH:MM-HH:MM, for example 09:00-18:00.' });
  }
  const safeCompanyUrl = companyLinkedinUrl === undefined ? null : normalizeCompanyPageUrl(companyLinkedinUrl);
  if (companyLinkedinUrl !== undefined && asText(companyLinkedinUrl) && !safeCompanyUrl) {
    return res.status(400).json({ error: 'Company Page URL must be a LinkedIn URL such as https://www.linkedin.com/company/your-company/.' });
  }
  try {
    const owner = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!owner) return res.status(404).json({ error: 'Selected platform user was not found.' });

    const duplicate = await prisma.linkedInAccount.findFirst({ where: { userId, username: safeUsername } });
    if (duplicate) return res.status(409).json({ error: 'That LinkedIn login is already managed for this platform user.' });

    const account = await prisma.linkedInAccount.create({
      data: {
        userId,
        name: safeName,
        username: safeUsername,
        status: 'DISCONNECTED',
        companyName: asText(companyName, 200),
        companyLinkedinUrl: safeCompanyUrl,
        dailyLimit: clampDailyLimit(dailyLimit),
        workingDays: typeof workingDays === 'string' && workingDays.trim() ? workingDays.trim() : 'Mon,Tue,Wed,Thu,Fri',
        workingHours: typeof workingHours === 'string' && workingHours.trim() ? workingHours.trim() : '09:00-17:00',
        timezone: typeof timezone === 'string' && timezone.trim() ? timezone.trim() : 'UTC'
      },
      include: { user: { select: { id: true, name: true, email: true } }, campaigns: { select: { id: true, name: true, status: true, dailyLimit: true, prospects: { select: { status: true } } } }, chatAutomation: { select: { enabled: true, lastRunAt: true } } }
    });
    return res.status(201).json(await accountSnapshot(account));
  } catch (error: any) {
    console.error('Admin account create error:', error);
    return res.status(500).json({ error: error.message || 'Failed to create managed account.' });
  }
});

router.patch('/accounts/:accountId', async (req: AuthenticatedRequest, res: Response) => {
  const { name, username, dailyLimit, workingDays, workingHours, timezone, status, companyName, companyLinkedinUrl } = req.body || {};
  if (workingHours !== undefined && (!workingHours || !HOURS_PATTERN.test(workingHours))) {
    return res.status(400).json({ error: 'Working hours must use HH:MM-HH:MM, for example 09:00-18:00.' });
  }
  if (status !== undefined && !ACCOUNT_STATUSES.has(status)) {
    return res.status(400).json({ error: 'Invalid account status.' });
  }
  const safeCompanyUrl = companyLinkedinUrl === undefined ? undefined : normalizeCompanyPageUrl(companyLinkedinUrl);
  if (companyLinkedinUrl !== undefined && asText(companyLinkedinUrl) && !safeCompanyUrl) {
    return res.status(400).json({ error: 'Company Page URL must be a LinkedIn URL such as https://www.linkedin.com/company/your-company/.' });
  }
  try {
    const existing = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId } });
    if (!existing) return res.status(404).json({ error: 'Managed account not found.' });

    if (status === 'ARCHIVED') {
      const running = await prisma.campaign.count({ where: { accountId: existing.id, status: 'RUNNING' } });
      if (running) return res.status(409).json({ error: 'Pause this account’s running campaign before archiving it.' });
    }
    const account = await prisma.linkedInAccount.update({
      where: { id: existing.id },
      data: {
        ...(typeof name === 'string' && name.trim() ? { name: name.trim() } : {}),
        ...(typeof username === 'string' && username.trim() ? { username: username.trim() } : {}),
        ...(dailyLimit !== undefined ? { dailyLimit: clampDailyLimit(dailyLimit) } : {}),
        ...(typeof workingDays === 'string' && workingDays.trim() ? { workingDays: workingDays.trim() } : {}),
        ...(typeof workingHours === 'string' && workingHours.trim() ? { workingHours: workingHours.trim() } : {}),
        ...(typeof timezone === 'string' && timezone.trim() ? { timezone: timezone.trim() } : {}),
        ...(companyName !== undefined ? { companyName: asText(companyName, 200) } : {}),
        ...(companyLinkedinUrl !== undefined ? { companyLinkedinUrl: safeCompanyUrl } : {}),
        ...(status === 'ARCHIVED' ? { companyWorkspaceActive: false } : {}),
        ...(status ? { status } : {})
      },
      include: { user: { select: { id: true, name: true, email: true } }, campaigns: { select: { id: true, name: true, status: true, dailyLimit: true, prospects: { select: { status: true } } } }, chatAutomation: { select: { enabled: true, lastRunAt: true } } }
    });
    return res.json(await accountSnapshot(account));
  } catch (error: any) {
    console.error('Admin account update error:', error);
    return res.status(500).json({ error: error.message || 'Failed to update managed account.' });
  }
});

// A Company workspace is an account-scoped console. All of its data belongs to the selected
// managed account; it does not read the owner's global persona, content calendar, or user-level
// autopilot settings.
router.get('/accounts/:accountId/workspace', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const account = await prisma.linkedInAccount.findUnique({
      where: { id: req.params.accountId },
      include: {
        user: { select: { id: true, name: true, email: true } },
        campaigns: {
          select: {
            id: true, name: true, status: true, dailyLimit: true, workingDays: true, workingHours: true,
            timezone: true, createdAt: true, updatedAt: true, prospects: { select: { status: true, sentAt: true, acceptedAt: true } }
          },
          orderBy: { createdAt: 'desc' },
          take: 100
        },
        chatAutomation: { select: { enabled: true, lastRunAt: true } }
      }
    });
    if (!account) return res.status(404).json({ error: 'Managed account not found.' });

    const since = new Date();
    since.setDate(since.getDate() - 6);
    since.setHours(0, 0, 0, 0);
    const [persona, publishingPosts, replies, leadGroups, activity, dailyInvites] = await Promise.all([
      prisma.accountAiPersona.findUnique({ where: { accountId: account.id } }),
      prisma.scheduledPost.findMany({
        where: { linkedInAccountId: account.id },
        select: { id: true, status: true },
        orderBy: { scheduledTime: 'asc' },
        take: 500
      }),
      prisma.suggestedReply.findMany({
        where: { linkedInAccountId: account.id },
        select: {
          id: true, senderName: true, linkedinUrl: true, conversationText: true, suggestedText: true,
          replyCategory: true, status: true, crmReviewStatus: true, qualificationStatus: true,
          summary: true, followUpAction: true, company: true, createdAt: true
        },
        orderBy: { createdAt: 'desc' },
        take: 300
      }),
      prisma.crmLead.groupBy({ where: { accountId: account.id }, by: ['status'], _count: { _all: true } }),
      prisma.adminActivity.findMany({ where: { accountId: account.id }, orderBy: { createdAt: 'desc' }, take: 40 }),
      prisma.campaignProspect.findMany({
        where: { campaign: { accountId: account.id }, sentAt: { gte: since } },
        select: { sentAt: true, status: true }
      })
    ]);

    const campaigns = account.campaigns.map((campaign) => ({
      id: campaign.id,
      name: campaign.name,
      status: campaign.status,
      dailyLimit: campaign.dailyLimit,
      workingDays: campaign.workingDays,
      workingHours: campaign.workingHours,
      timezone: campaign.timezone,
      createdAt: campaign.createdAt,
      updatedAt: campaign.updatedAt,
      counts: countStatuses(campaign.prospects),
      prospects: campaign.prospects.length
    }));
    const campaignCounts = campaigns.reduce((totals: Record<string, number>, campaign) => {
      for (const [status, count] of Object.entries(campaign.counts)) totals[status] = (totals[status] || 0) + count;
      return totals;
    }, {});
    const leadCounts = Object.fromEntries(leadGroups.map((row) => [row.status, row._count._all]));
    const daily = Array.from({ length: 7 }, (_, index) => {
      const date = new Date(since);
      date.setDate(date.getDate() + index);
      const key = date.toISOString().slice(0, 10);
      return { date: key, invited: 0 };
    });
    for (const prospect of dailyInvites) {
      if (!prospect.sentAt || !['INVITED', 'ACCEPTED'].includes(prospect.status)) continue;
      const bucket = daily.find((item) => item.date === prospect.sentAt!.toISOString().slice(0, 10));
      if (bucket) bucket.invited += 1;
    }

    return res.json({
      account: await accountSnapshot(account),
      // The saved Company Page is a navigation target, not the company's website. Only seed
      // the display name here so a new persona cannot accidentally treat LinkedIn as its URL.
      persona: persona || { companyName: account.companyName || '' },
      campaigns,
      inbox: replies,
      activity,
      analytics: {
        leads: leadCounts,
        campaignCounts,
        campaigns: { total: campaigns.length, running: campaigns.filter((campaign) => campaign.status === 'RUNNING').length },
        inbox: { total: replies.length, needsReview: replies.filter((reply) => reply.crmReviewStatus === 'PENDING').length },
        content: {
          total: publishingPosts.length,
          drafts: publishingPosts.filter((item) => item.status === 'DRAFT').length,
          scheduled: publishingPosts.filter((item) => item.status === 'SCHEDULED').length
        },
        daily
      }
    });
  } catch (error: any) {
    console.error('Admin company workspace load error:', error);
    return res.status(500).json({ error: error.message || 'Failed to load the Company workspace.' });
  }
});

router.put('/accounts/:accountId/workspace/persona', async (req: AuthenticatedRequest, res: Response) => {
  const payload = companyPersonaPayload(req.body || {});
  if (!Object.keys(payload).length) return res.status(400).json({ error: 'Include at least one persona field to save.' });
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId }, select: { id: true, name: true, status: true } });
    if (!account) return res.status(404).json({ error: 'Managed account not found.' });
    if (account.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts are read-only.' });
    const persona = await prisma.accountAiPersona.upsert({
      where: { accountId: account.id },
      create: { accountId: account.id, ...payload },
      update: payload
    });
    await prisma.adminActivity.create({
      data: { accountId: account.id, type: 'COMPANY_PERSONA_UPDATED', message: `Company AI persona was updated for ${account.name}.` }
    });
    return res.json(persona);
  } catch (error: any) {
    console.error('Admin company persona update error:', error);
    return res.status(500).json({ error: error.message || 'Failed to save the Company AI persona.' });
  }
});

// Full publishing calendar for a managed LinkedIn account. Unlike the internal Company
// planning calendar below, these rows are ScheduledPost records and use the same publisher
// and PDF workflow as the normal Content section.
router.get('/accounts/:accountId/workspace/publishing', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId }, select: { id: true, userId: true, status: true } });
    if (!account) return res.status(404).json({ error: 'Managed account not found.' });
    const posts = await prisma.scheduledPost.findMany({
      where: { linkedInAccountId: account.id },
      orderBy: { scheduledTime: 'asc' }
    });
    return res.json(posts);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to load the account publishing calendar.' });
  }
});

router.post('/accounts/:accountId/workspace/publishing', async (req: AuthenticatedRequest, res: Response) => {
  const title = asText(req.body?.title, 200);
  const content = asLongText(req.body?.content, 20_000);
  const status = publishingPostStatus(req.body?.status ?? 'SCHEDULED');
  const scheduledTime = publishingDate(req.body?.scheduledTime);
  if (!title || !content || !status || !scheduledTime) return res.status(400).json({ error: 'A title, content, valid scheduled time, and DRAFT or SCHEDULED status are required.' });
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId }, select: { id: true, userId: true, name: true, status: true } });
    if (!account) return res.status(404).json({ error: 'Managed account not found.' });
    if (account.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts are read-only.' });
    const initialState = accountPostCreateState(status);
    const post = await prisma.scheduledPost.create({ data: {
      userId: account.userId,
      linkedInAccountId: account.id,
      title,
      content,
      imageUrl: asText(req.body?.imageUrl, 2_000),
      scheduledTime,
      ...initialState
    } });
    const message = initialState.reviewStatus === 'PENDING'
      ? `Publishing post “${title}” was submitted for approval for ${account.name}.`
      : `Publishing draft “${title}” was created for ${account.name}.`;
    await prisma.adminActivity.create({ data: { accountId: account.id, type: initialState.reviewStatus === 'PENDING' ? 'ACCOUNT_POST_SUBMITTED' : 'ACCOUNT_POST_CREATED', message } });
    return res.status(201).json(post);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to create the publishing post.' });
  }
});

router.put('/accounts/:accountId/workspace/publishing/:postId', async (req: AuthenticatedRequest, res: Response) => {
  const update: Record<string, string | Date | null> = {};
  let changesPublishableContent = false;
  if (req.body?.title !== undefined) { const title = asText(req.body.title, 200); if (!title) return res.status(400).json({ error: 'A post title is required.' }); update.title = title; }
  if (req.body?.title !== undefined) changesPublishableContent = true;
  if (req.body?.content !== undefined) { const content = asLongText(req.body.content, 20_000); if (!content) return res.status(400).json({ error: 'Post content is required.' }); update.content = content; changesPublishableContent = true; }
  if (req.body?.imageUrl !== undefined) { update.imageUrl = asText(req.body.imageUrl, 2_000); changesPublishableContent = true; }
  if (req.body?.scheduledTime !== undefined) { const scheduledTime = publishingDate(req.body.scheduledTime); if (!scheduledTime) return res.status(400).json({ error: 'Choose a valid scheduled time.' }); update.scheduledTime = scheduledTime; changesPublishableContent = true; }
  const requestedStatus = req.body?.status === undefined ? null : publishingPostStatus(req.body.status);
  if (req.body?.status !== undefined && !requestedStatus) return res.status(400).json({ error: 'Post status must be DRAFT or SCHEDULED.' });
  if (requestedStatus === 'SCHEDULED' || changesPublishableContent) {
    // Changes made after approval must be reviewed again. Treating a direct SCHEDULED
    // API update the same way keeps this safeguard intact outside the web interface too.
    update.status = 'DRAFT';
    update.reviewStatus = 'PENDING';
    update.reviewNote = null;
    update.reviewedAt = null;
    update.reviewedBy = null;
  } else if (requestedStatus === 'DRAFT') {
    update.status = 'DRAFT';
    update.reviewStatus = 'DRAFT';
    update.reviewNote = null;
    update.reviewedAt = null;
    update.reviewedBy = null;
  }
  if (!Object.keys(update).length) return res.status(400).json({ error: 'Include a publishing post field to update.' });
  try {
    const post = await prisma.scheduledPost.findFirst({ where: { id: req.params.postId, linkedInAccountId: req.params.accountId }, include: { linkedInAccount: { select: { name: true, status: true } } } });
    if (!post) return res.status(404).json({ error: 'Publishing post not found for this account.' });
    if (post.linkedInAccount?.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts are read-only.' });
    if (['PUBLISHED', 'PROCESSING'].includes(post.status)) return res.status(409).json({ error: 'Published or processing posts cannot be changed.' });
    const saved = await prisma.scheduledPost.update({ where: { id: post.id }, data: update });
    if (update.reviewStatus === 'PENDING') {
      await prisma.adminActivity.create({
        data: { accountId: req.params.accountId, type: 'ACCOUNT_POST_RESUBMITTED', message: `Publishing post “${saved.title}” was updated and returned to approval for ${post.linkedInAccount?.name || 'this account'}.` }
      });
    }
    return res.json(saved);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to update the publishing post.' });
  }
});

// Delete many account posts at once. Published and processing posts stay, as with single deletes.
router.post('/accounts/:accountId/workspace/publishing/bulk-delete', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = parseBulkIds(req.body);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId }, select: { id: true, status: true } });
    if (!account) return res.status(404).json({ error: 'Managed account not found.' });
    if (account.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts are read-only.' });
    const result = await prisma.scheduledPost.deleteMany({
      where: { id: { in: parsed.ids }, linkedInAccountId: account.id, status: { notIn: ['PUBLISHED', 'PROCESSING'] } }
    });
    return res.json({ deleted: result.count, skipped: parsed.ids.length - result.count });
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to delete the posts.' });
  }
});

router.delete('/accounts/:accountId/workspace/publishing/:postId', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const post = await prisma.scheduledPost.findFirst({ where: { id: req.params.postId, linkedInAccountId: req.params.accountId }, include: { linkedInAccount: { select: { status: true } } } });
    if (!post) return res.status(404).json({ error: 'Publishing post not found for this account.' });
    if (post.linkedInAccount?.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts are read-only.' });
    if (['PUBLISHED', 'PROCESSING'].includes(post.status)) return res.status(409).json({ error: 'Published or processing posts cannot be deleted from the calendar.' });
    await prisma.scheduledPost.delete({ where: { id: post.id } });
    return res.status(204).send();
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to delete the publishing post.' });
  }
});

router.post('/accounts/:accountId/workspace/publishing/:postId/review', async (req: AuthenticatedRequest, res: Response) => {
  const decision = asText(req.body?.decision, 20)?.toUpperCase();
  const reviewNote = asLongText(req.body?.reviewNote, 2_000);
  if (!['APPROVE', 'REJECT'].includes(decision || '')) return res.status(400).json({ error: 'Choose APPROVE or REJECT.' });
  try {
    const post = await prisma.scheduledPost.findFirst({
      where: { id: req.params.postId, linkedInAccountId: req.params.accountId },
      include: { linkedInAccount: { select: { id: true, name: true, status: true } } }
    });
    if (!post || !post.linkedInAccount) return res.status(404).json({ error: 'Publishing post not found for this account.' });
    if (post.linkedInAccount.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts are read-only.' });
    if (['PUBLISHED', 'PROCESSING'].includes(post.status)) return res.status(409).json({ error: 'Published or processing posts cannot be reviewed.' });

    const approved = decision === 'APPROVE';
    const scheduledTime = approved ? scheduleAfterApproval(post.scheduledTime) : post.scheduledTime;
    const saved = await prisma.scheduledPost.update({
      where: { id: post.id },
      data: {
        status: approved ? 'SCHEDULED' : 'DRAFT',
        reviewStatus: approved ? 'APPROVED' : 'REJECTED',
        reviewNote,
        reviewedAt: new Date(),
        reviewedBy: req.userId,
        ...(approved ? { scheduledTime } : {})
      }
    });
    const scheduledChanged = approved && scheduledTime.getTime() !== post.scheduledTime.getTime();
    const message = approved
      ? `Publishing post “${post.title}” was approved${scheduledChanged ? ' and moved five minutes ahead because its original time passed' : ''}.`
      : `Publishing post “${post.title}” was sent back to drafts.`;
    await prisma.adminActivity.create({ data: { accountId: post.linkedInAccount.id, type: approved ? 'ACCOUNT_POST_APPROVED' : 'ACCOUNT_POST_REJECTED', message } });
    return res.json({ post: saved, message });
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to review the publishing post.' });
  }
});

router.post('/accounts/:accountId/workspace/publishing/:postId/publish', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const post = await prisma.scheduledPost.findFirst({ where: { id: req.params.postId, linkedInAccountId: req.params.accountId }, include: { linkedInAccount: { select: { id: true, userId: true, name: true, status: true, companyWorkspaceActive: true } } } });
    if (!post || !post.linkedInAccount) return res.status(404).json({ error: 'Publishing post not found for this account.' });
    if (post.status === 'PUBLISHED') return res.json({ message: 'This post was already published.' });
    if (post.status === 'PROCESSING') return res.status(409).json({ error: 'This post is already being published.' });
    if (!isApprovedAccountPost(post.reviewStatus)) return res.status(409).json({ error: 'Approve this post before publishing it.' });
    if (post.linkedInAccount.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts cannot publish.' });
    if (post.linkedInAccount.companyWorkspaceActive) return res.status(409).json({ error: 'End manual Company mode before publishing from this account.' });
    // Atomic claim (a double click or the scheduler cannot also take it), released again if
    // the job cannot be enqueued so the post never sits in PROCESSING with no job behind it.
    const claimed = await prisma.scheduledPost.updateMany({ where: { id: post.id, status: post.status }, data: { status: 'PROCESSING', lastError: null } });
    if (claimed.count !== 1) return res.status(409).json({ error: 'This post is already being published.' });
    let job;
    try {
      job = await queueJob('PUBLISH_ACCOUNT_POST', { postId: post.id, accountId: post.linkedInAccount.id, userId: post.linkedInAccount.userId }, post.linkedInAccount.userId);
    } catch (queueError) {
      await prisma.scheduledPost.updateMany({ where: { id: post.id, status: 'PROCESSING' }, data: { status: post.status } }).catch(() => {});
      throw queueError;
    }
    return res.json({ message: `Publishing “${post.title}” has been queued for ${post.linkedInAccount.name}.`, jobId: job.id });
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to queue the publishing post.' });
  }
});

router.post('/accounts/:accountId/workspace/publishing/:postId/retry', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const post = await prisma.scheduledPost.findFirst({ where: { id: req.params.postId, linkedInAccountId: req.params.accountId }, include: { linkedInAccount: { select: { id: true, userId: true, name: true, status: true, companyWorkspaceActive: true } } } });
    if (!post || !post.linkedInAccount) return res.status(404).json({ error: 'Publishing post not found for this account.' });
    if (post.status !== 'FAILED') return res.status(409).json({ error: 'Only a failed post can be retried.' });
    if (!isApprovedAccountPost(post.reviewStatus)) return res.status(409).json({ error: 'Approve this post before retrying it.' });
    if (post.linkedInAccount.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts cannot publish.' });
    if (post.linkedInAccount.companyWorkspaceActive) return res.status(409).json({ error: 'End manual Company mode before retrying this post.' });
    const claimed = await prisma.scheduledPost.updateMany({ where: { id: post.id, status: 'FAILED' }, data: { status: 'PROCESSING', lastError: null } });
    if (claimed.count !== 1) return res.status(409).json({ error: 'Only a failed post can be retried.' });
    let job;
    try {
      job = await queueJob('PUBLISH_ACCOUNT_POST', { postId: post.id, accountId: post.linkedInAccount.id, userId: post.linkedInAccount.userId }, post.linkedInAccount.userId);
    } catch (queueError) {
      await prisma.scheduledPost.updateMany({ where: { id: post.id, status: 'PROCESSING' }, data: { status: 'FAILED' } }).catch(() => {});
      throw queueError;
    }
    await prisma.adminActivity.create({ data: { accountId: post.linkedInAccount.id, type: 'ACCOUNT_POST_RETRY_QUEUED', message: `A retry was queued for “${post.title}” for ${post.linkedInAccount.name}.` } });
    return res.json({ message: `Retry for “${post.title}” has been queued.`, jobId: job.id });
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to queue the publishing retry.' });
  }
});

router.get('/accounts/:accountId/workspace/publishing/config', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId }, select: { id: true } });
    if (!account) return res.status(404).json({ error: 'Managed account not found.' });
    const config = await prisma.accountPublishingConfig.upsert({ where: { accountId: account.id }, create: { accountId: account.id }, update: {} });
    return res.json(config);
  } catch (error: any) { return res.status(500).json({ error: error.message || 'Failed to load publishing settings.' }); }
});

router.post('/accounts/:accountId/workspace/publishing/config', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId }, select: { id: true, status: true } });
    if (!account) return res.status(404).json({ error: 'Managed account not found.' });
    if (account.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts are read-only.' });
    const config = await prisma.accountPublishingConfig.upsert({ where: { accountId: account.id }, create: { accountId: account.id, ...publishingConfigPayload(req.body || {}) }, update: publishingConfigPayload(req.body || {}) });
    return res.json(config);
  } catch (error: any) { return res.status(500).json({ error: error.message || 'Failed to save publishing settings.' }); }
});

router.post('/accounts/:accountId/workspace/publishing/generate', async (req: AuthenticatedRequest, res: Response) => {
  const topic = asLongText(req.body?.topic, 4_000);
  if (!topic) return res.status(400).json({ error: 'A topic is required to generate content.' });
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId }, select: { id: true, userId: true, status: true } });
    if (!account) return res.status(404).json({ error: 'Managed account not found.' });
    if (account.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts are read-only.' });
    const [persona, ownerMemory] = await Promise.all([prisma.accountAiPersona.findUnique({ where: { accountId: account.id } }), prisma.aIMemory.findUnique({ where: { userId: account.userId } })]);
    const { generatePost } = await import('../services/ai/service');
    const content = await generatePost((persona || ownerMemory || {}) as any, asText(req.body?.postType, 100) || 'Thought Leadership', topic, asLongText(req.body?.extraInstructions, 4_000) || '');
    return res.json({ content });
  } catch (error: any) { return res.status(500).json({ error: error.message || 'Failed to generate account content.' }); }
});

router.post('/accounts/:accountId/workspace/publishing/upload-image', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId }, select: { userId: true } });
    if (!account) return res.status(404).json({ error: 'Account not found.' });
    return res.status(201).json(savePostImage(req, account.userId, req.body));
  } catch (error) {
    if (error instanceof PostImageError) return res.status(400).json({ error: error.message });
    console.error('Account post image upload error:', error instanceof Error ? error.message : 'unknown error');
    return res.status(500).json({ error: 'Could not upload the image.' });
  }
});

router.post('/accounts/:accountId/workspace/publishing/upload-pdf/preview', async (req: AuthenticatedRequest, res: Response) => {
  const { pdfBase64, images, startDateTime } = req.body || {};
  const startDate = publishingDate(startDateTime);
  if (!pdfBase64 || !startDate) return res.status(400).json({ error: 'A PDF and valid start date and time are required.' });
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId }, select: { id: true, userId: true, status: true } });
    if (!account) return res.status(404).json({ error: 'Managed account not found.' });
    if (account.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts are read-only.' });
    const { extractPostsFromPdf, buildDraftPosts } = require('../services/pdfParser');
    const extracted = await extractPostsFromPdf(Buffer.from(pdfBase64, 'base64'));
    const mediaItems: Array<{ url: string; mediaType: 'image' | 'document' }> = [];
    if (Array.isArray(images)) {
      for (const image of images.slice(0, extracted.posts.length)) {
        if (!image?.base64 || !image?.filename) continue;
        const cleanName = String(image.filename).replace(/[^a-zA-Z0-9.-]/g, '_');
        const uniqueName = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${cleanName}`;
        const uploadUrl = saveOwnedUpload(account.userId, uniqueName, Buffer.from(image.base64, 'base64'));
        const proxyPrefix = (req as any).proxyPrefix || '';
        const protocol = proxyPrefix ? 'https' : req.protocol;
        mediaItems.push({ url: `${protocol}://${req.get('host')}${proxyPrefix}${uploadUrl}`, mediaType: cleanName.toLowerCase().endsWith('.pdf') ? 'document' : 'image' });
      }
    }
    return res.json({ success: true, posts: buildDraftPosts(extracted, mediaItems, startDate) });
  } catch (error: any) { return res.status(500).json({ error: error.message || 'Failed to extract posts from this PDF.' }); }
});

router.post('/accounts/:accountId/workspace/publishing/upload-pdf/confirm', async (req: AuthenticatedRequest, res: Response) => {
  const posts = req.body?.posts;
  if (!Array.isArray(posts) || !posts.length || posts.some((post) => !post?.title || !post?.content || !publishingDate(post?.scheduledTime))) return res.status(400).json({ error: 'Every PDF post needs a title, content, and valid scheduled time.' });
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId }, select: { id: true, userId: true, name: true, status: true } });
    if (!account) return res.status(404).json({ error: 'Managed account not found.' });
    if (account.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts are read-only.' });
    const { commitScheduledPosts } = require('../services/pdfParser');
    const count = await commitScheduledPosts(account.userId, posts, account.id, { status: 'DRAFT', reviewStatus: 'PENDING' });
    await prisma.adminActivity.create({ data: { accountId: account.id, type: 'ACCOUNT_PDF_POSTS_SUBMITTED', message: `${count} PDF post(s) were submitted for approval for ${account.name}.` } });
    return res.json({ success: true, count, message: `${count} PDF post(s) were submitted for approval for ${account.name}.` });
  } catch (error: any) { return res.status(500).json({ error: error.message || 'Failed to schedule PDF posts.' }); }
});

router.post('/accounts/:accountId/workspace/content', async (req: AuthenticatedRequest, res: Response) => {
  const title = asText(req.body?.title, 200);
  const content = asLongText(req.body?.content, 20_000);
  const status = companyContentStatus(req.body?.status ?? 'DRAFT');
  const scheduledFor = companyScheduledFor(req.body?.scheduledFor);
  if (!title || !content || !status) return res.status(400).json({ error: 'A title, content, and valid content status are required.' });
  if (scheduledFor === undefined) return res.status(400).json({ error: 'Choose a valid Company Content Calendar date and time.' });
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId }, select: { id: true, name: true, status: true } });
    if (!account) return res.status(404).json({ error: 'Managed account not found.' });
    if (account.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts are read-only.' });
    const item = await prisma.accountContentItem.create({ data: { accountId: account.id, title, content, status, scheduledFor } });
    await prisma.adminActivity.create({
      data: { accountId: account.id, type: 'COMPANY_CONTENT_CREATED', message: `Company content draft “${title}” was created for ${account.name}.` }
    });
    return res.status(201).json(item);
  } catch (error: any) {
    console.error('Admin company content create error:', error);
    return res.status(500).json({ error: error.message || 'Failed to create the Company content draft.' });
  }
});

router.patch('/accounts/:accountId/workspace/content/:contentId', async (req: AuthenticatedRequest, res: Response) => {
  const update: Record<string, string | Date | null> = {};
  if (req.body?.title !== undefined) {
    const title = asText(req.body.title, 200);
    if (!title) return res.status(400).json({ error: 'A content title is required.' });
    update.title = title;
  }
  if (req.body?.content !== undefined) {
    const content = asLongText(req.body.content, 20_000);
    if (!content) return res.status(400).json({ error: 'Content cannot be empty.' });
    update.content = content;
  }
  if (req.body?.status !== undefined) {
    const status = companyContentStatus(req.body.status);
    if (!status) return res.status(400).json({ error: 'Content status must be DRAFT, READY, or ARCHIVED.' });
    update.status = status;
  }
  if (req.body?.scheduledFor !== undefined) {
    const scheduledFor = companyScheduledFor(req.body.scheduledFor);
    if (scheduledFor === undefined) return res.status(400).json({ error: 'Choose a valid Company Content Calendar date and time.' });
    update.scheduledFor = scheduledFor;
  }
  if (!Object.keys(update).length) return res.status(400).json({ error: 'Include a content field to update.' });
  try {
    const item = await prisma.accountContentItem.findFirst({ where: { id: req.params.contentId, accountId: req.params.accountId }, include: { account: { select: { name: true, status: true } } } });
    if (!item) return res.status(404).json({ error: 'Company content draft not found for this account.' });
    if (item.account.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts are read-only.' });
    const updated = await prisma.accountContentItem.update({ where: { id: item.id }, data: update });
    await prisma.adminActivity.create({ data: { accountId: item.accountId, type: 'COMPANY_CONTENT_UPDATED', message: `Company content draft “${updated.title}” was updated for ${item.account.name}.` } });
    return res.json(updated);
  } catch (error: any) {
    console.error('Admin company content update error:', error);
    return res.status(500).json({ error: error.message || 'Failed to update the Company content draft.' });
  }
});

router.delete('/accounts/:accountId/workspace/content/:contentId', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const item = await prisma.accountContentItem.findFirst({ where: { id: req.params.contentId, accountId: req.params.accountId }, include: { account: { select: { name: true, status: true } } } });
    if (!item) return res.status(404).json({ error: 'Company content draft not found for this account.' });
    if (item.account.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts are read-only.' });
    await prisma.accountContentItem.delete({ where: { id: item.id } });
    await prisma.adminActivity.create({ data: { accountId: item.accountId, type: 'COMPANY_CONTENT_DELETED', message: `Company content draft “${item.title}” was deleted for ${item.account.name}.` } });
    return res.status(204).send();
  } catch (error: any) {
    console.error('Admin company content delete error:', error);
    return res.status(500).json({ error: error.message || 'Failed to delete the Company content draft.' });
  }
});

router.post('/accounts/:accountId/browser/:action', async (req: AuthenticatedRequest, res: Response) => {
  const action = req.params.action;
  if (action !== 'launch' && action !== 'close') return res.status(400).json({ error: 'Browser action must be launch or close.' });
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId } });
    if (!account) return res.status(404).json({ error: 'Managed account not found.' });
    if (account.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts cannot launch a browser.' });

    const job = await queueJob(action === 'launch' ? 'LAUNCH_BROWSER' : 'CLOSE_BROWSER', {
      userId: account.userId,
      accountId: account.id
    }, account.userId);
    return res.status(202).json({ jobId: job.id, message: `Browser ${action} queued for ${account.name}.` });
  } catch (error: any) {
    console.error('Admin browser action error:', error);
    return res.status(500).json({ error: error.message || 'Failed to queue browser action.' });
  }
});

router.get('/setup/capabilities', (_req: AuthenticatedRequest, res: Response) => {
  res.json({ cookieImport: cookieImportAvailable(), credentialLogin: 'MANAGED_BROWSER', fileImport: ['csv', 'xlsx', 'xls'], searchExtraction: false });
});

router.get('/setup/jobs/:jobId', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const job = await prisma.job.findUnique({ where: { id: req.params.jobId }, select: { id: true, type: true, status: true, error: true } });
    if (!job || !['LAUNCH_BROWSER', 'IMPORT_LINKEDIN_COOKIES', 'VERIFY_LINKEDIN_SESSION'].includes(job.type)) return res.status(404).json({ error: 'Setup job not found.' });
    return res.json({ id: job.id, type: job.type, status: job.status, error: job.error ? safeOperationsMessage(job.error) : null });
  } catch { return res.status(500).json({ error: 'Could not read setup job status.' }); }
});

router.post('/accounts/:accountId/session/check', async (req: AuthenticatedRequest, res: Response) => {
  if (req.body?.confirmedProfile !== true) return res.status(400).json({ error: 'Confirm that you inspected the correct LinkedIn profile in the live browser.' });
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId }, include: { chatAutomation: { select: { enabled: true } } } });
    if (!account || account.status === 'ARCHIVED') return res.status(404).json({ error: 'Active managed account not found.' });
    if (account.companyWorkspaceActive || account.chatAutomation?.enabled || await prisma.campaign.count({ where: { userId: account.userId, status: 'RUNNING' } })) {
      return res.status(409).json({ error: 'Pause this owner’s campaigns, chat automation, and company mode before checking its session.' });
    }
    const job = await queueJob('VERIFY_LINKEDIN_SESSION', { userId: account.userId, accountId: account.id }, account.userId);
    return res.status(202).json({ jobId: job.id });
  } catch {
    return res.status(503).json({ error: 'Could not queue the session check.' });
  }
});

router.post('/accounts/:accountId/session/cookies', async (req: AuthenticatedRequest, res: Response) => {
  if (!cookieImportAvailable()) return res.status(503).json({ error: 'Cookie import is not configured on this server.' });
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId }, include: { chatAutomation: { select: { enabled: true } } } });
    if (!account || account.status === 'ARCHIVED') return res.status(404).json({ error: 'Active managed account not found.' });
    if (account.companyWorkspaceActive || account.chatAutomation?.enabled || await prisma.campaign.count({ where: { userId: account.userId, status: 'RUNNING' } })) {
      return res.status(409).json({ error: 'Pause this owner’s campaigns, chat automation, and company mode before changing the LinkedIn session.' });
    }
    let cookies: ReturnType<typeof parseLinkedinCookies>;
    try { cookies = parseLinkedinCookies(req.body?.cookies); }
    catch (error: any) { return res.status(400).json({ error: error.message || 'Invalid cookie export.' }); }
    let token: string;
    try { token = await storeLinkedinCookies(cookies, account.id); }
    catch { return res.status(503).json({ error: 'Secure session handoff is unavailable. Check Redis and the server key.' }); }
    try {
      const job = await queueJob('IMPORT_LINKEDIN_COOKIES', { userId: account.userId, accountId: account.id, token }, account.userId);
      return res.status(202).json({ jobId: job.id, message: 'Session import queued. The cookie JSON is not saved in the job record.' });
    } catch {
      await discardLinkedinCookies(token).catch(() => {});
      return res.status(503).json({ error: 'Could not queue the session import.' });
    }
  } catch (error: any) {
    console.error('Admin session import setup error:', error);
    return res.status(500).json({ error: 'Could not prepare the session import.' });
  }
});

// Company mode reserves the isolated browser for a person to use LinkedIn's Page controls.
// We reserve it before queueing navigation, then re-check it in the worker, so another admin
// cannot start outreach or inbox automation in the gap before the browser opens.
router.post('/accounts/:accountId/company/open', async (req: AuthenticatedRequest, res: Response) => {
  let releaseReservation = false;
  try {
    const account = await prisma.$transaction(async (tx) => {
      const current = await tx.linkedInAccount.findUnique({
        where: { id: req.params.accountId },
        include: { chatAutomation: { select: { enabled: true } } }
      });
      if (!current) throw new Error('Managed account not found.');
      const companyLinkedinUrl = normalizeCompanyPageUrl(current.companyLinkedinUrl);
      if (!companyLinkedinUrl) throw new Error('Save a valid LinkedIn Company Page URL before opening company mode.');
      const runningCampaigns = await tx.campaign.count({ where: { accountId: current.id, status: 'RUNNING' } });
      const blocked = companyWorkspaceBlocker({
        archived: current.status === 'ARCHIVED',
        runningCampaigns,
        chatAutomationEnabled: Boolean(current.chatAutomation?.enabled)
      });
      if (blocked) throw new Error(blocked);
      releaseReservation = !current.companyWorkspaceActive;
      if (!current.companyWorkspaceActive) {
        await tx.linkedInAccount.update({ where: { id: current.id }, data: { companyWorkspaceActive: true } });
      }
      return { id: current.id, userId: current.userId, name: current.name, companyName: current.companyName, companyLinkedinUrl };
    });

    try {
      const job = await queueJob('OPEN_COMPANY_PAGE', { userId: account.userId, accountId: account.id }, account.userId);
      await prisma.adminActivity.create({
        data: {
          accountId: account.id,
          type: 'COMPANY_WORKSPACE_QUEUED',
          message: `Company workspace queued for ${account.companyName || account.companyLinkedinUrl}. Campaign and chat automation remain paused.`,
          metadata: JSON.stringify({ companyLinkedinUrl: account.companyLinkedinUrl, jobId: job.id })
        }
      });
      return res.status(202).json({ jobId: job.id, message: `Company workspace queued for ${account.name}. Open the live browser when it is ready.` });
    } catch (error) {
      if (releaseReservation) {
        await prisma.linkedInAccount.update({ where: { id: account.id }, data: { companyWorkspaceActive: false } }).catch(() => {});
      }
      throw error;
    }
  } catch (error: any) {
    const message = error.message || 'Failed to open the company workspace.';
    const clientError = /not found|Save a valid|Pause this account|Archived accounts/i.test(message);
    return res.status(clientError ? 409 : 500).json({ error: message });
  }
});

// Ending the mode does not close the browser or change LinkedIn. It simply allows this account's
// campaign/chat controls to be used again after the administrator has stopped manual Page work.
router.post('/accounts/:accountId/company/close', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId } });
    if (!account) return res.status(404).json({ error: 'Managed account not found.' });
    if (account.companyWorkspaceActive) {
      await prisma.linkedInAccount.update({ where: { id: account.id }, data: { companyWorkspaceActive: false } });
      await prisma.adminActivity.create({
        data: {
          accountId: account.id,
          type: 'COMPANY_WORKSPACE_CLOSED',
          message: `Company workspace ended for ${account.companyName || account.name}. Campaign and chat controls can be used again.`,
          metadata: JSON.stringify({ companyLinkedinUrl: account.companyLinkedinUrl })
        }
      });
    }
    return res.json({ message: `Company workspace ended for ${account.name}.` });
  } catch (error: any) {
    console.error('Admin company workspace close error:', error);
    return res.status(500).json({ error: error.message || 'Failed to end the company workspace.' });
  }
});

router.post('/accounts/:accountId/chat-automation', async (req: AuthenticatedRequest, res: Response) => {
  if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be true or false.' });
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId } });
    if (!account) return res.status(404).json({ error: 'Managed account not found.' });
    if (account.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts cannot run chat automation.' });
    if (req.body.enabled && account.companyWorkspaceActive) return res.status(409).json({ error: 'End this account’s company workspace before enabling chat automation.' });
    const chatAutomation = await updateAccountChatAutomation(account.id, req.body.enabled);
    return res.json({ enabled: chatAutomation.enabled, lastRunAt: chatAutomation.lastRunAt });
  } catch (error: any) {
    console.error('Admin chat automation update error:', error);
    return res.status(500).json({ error: error.message || 'Failed to update chat automation.' });
  }
});

router.patch('/campaigns/:campaignId/account', async (req: AuthenticatedRequest, res: Response) => {
  const { accountId } = req.body || {};
  if (!accountId) return res.status(400).json({ error: 'A managed account is required.' });
  try {
    const [campaign, account] = await Promise.all([
      prisma.campaign.findUnique({ where: { id: req.params.campaignId } }),
      prisma.linkedInAccount.findUnique({ where: { id: accountId } })
    ]);
    if (!campaign || !account) return res.status(404).json({ error: 'Campaign or managed account was not found.' });
    if (campaign.userId !== account.userId) return res.status(409).json({ error: 'A campaign can only use an account owned by the same platform user.' });
    if (account.status === 'ARCHIVED') return res.status(409).json({ error: 'An archived account cannot be assigned to a campaign.' });
    if (campaign.status === 'RUNNING') return res.status(409).json({ error: 'Pause the campaign before changing its LinkedIn account.' });
    const processing = await prisma.campaignProspect.count({ where: { campaignId: campaign.id, status: 'PROCESSING' } });
    if (processing) return res.status(409).json({ error: 'Wait for the active prospect to finish before changing its LinkedIn account.' });
    const updated = await prisma.campaign.update({ where: { id: campaign.id }, data: { accountId: account.id } });
    return res.json(updated);
  } catch (error: any) {
    console.error('Admin campaign assignment error:', error);
    return res.status(500).json({ error: error.message || 'Failed to assign campaign.' });
  }
});

// Admin CRM overview. This is deliberately read-only: sending invitations remains an explicit
// campaign action, never something that happens because an administrator opened this page.
router.get('/overview', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const [accounts, leads, campaigns, replies, imports] = await Promise.all([
      prisma.linkedInAccount.count({ where: { status: { not: 'ARCHIVED' } } }),
      prisma.crmLead.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.campaign.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.suggestedReply.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.crmImport.count()
    ]);
    const toCounts = (rows: Array<{ status: string; _count: { _all: number } }>) => Object.fromEntries(rows.map((row) => [row.status, row._count._all]));
    return res.json({ accounts, leads: toCounts(leads), campaigns: toCounts(campaigns), inbox: toCounts(replies), imports });
  } catch (error: any) {
    console.error('Admin CRM overview error:', error);
    return res.status(500).json({ error: error.message || 'Failed to load the CRM overview.' });
  }
});

// Time-windowed, read-only operations dashboard. Invitation rates use the cohort sent in
// the selected window; acceptances on the trend chart use their actual acceptance date.
// Keeping those concepts separate avoids a misleading rate above 100% when older invites
// are accepted during a newer reporting window.
router.get('/dashboard', async (req: AuthenticatedRequest, res: Response) => {
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const accountId = asText(req.query.accountId, 100);
  try {
    const now = new Date();
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days + 1));
    const end = new Date(start.getTime() + days * 24 * 60 * 60 * 1000);
    const accounts = await prisma.linkedInAccount.findMany({
      select: { id: true, userId: true, name: true, username: true, status: true, createdAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
    });
    if (accountId && accountId !== 'ALL' && !accounts.some(account => account.id === accountId)) {
      return res.status(404).json({ error: 'Managed LinkedIn account not found.' });
    }
    const defaultAccountByUser = new Map<string, string>();
    for (const account of accounts) {
      if (!defaultAccountByUser.has(account.userId)) defaultAccountByUser.set(account.userId, account.id);
    }
    const selectedAccount = accounts.find(account => account.id === accountId);
    const includesLegacy = selectedAccount && defaultAccountByUser.get(selectedAccount.userId) === selectedAccount.id;
    const accountFilter = selectedAccount
      ? includesLegacy
        ? Prisma.sql`WHERE (c."accountId" = ${selectedAccount.id} OR (c."accountId" IS NULL AND c."userId" = ${selectedAccount.userId}))`
        : Prisma.sql`WHERE c."accountId" = ${selectedAccount.id}`
      : Prisma.empty;
    const eventAccountFilter = selectedAccount
      ? includesLegacy
        ? Prisma.sql`AND (c."accountId" = ${selectedAccount.id} OR (c."accountId" IS NULL AND c."userId" = ${selectedAccount.userId}))`
        : Prisma.sql`AND c."accountId" = ${selectedAccount.id}`
      : Prisma.empty;

    type CampaignRow = {
      id: string; name: string; status: string; accountId: string | null; userId: string; createdAt: Date;
      prospects: number; queued: number; invited: number; failed: number; reviewRequired: number;
      sent: number; acceptedFromSent: number; accepted: number; followUps: number;
    };
    type DayRow = { date: string; sent: number; accepted: number };
    const [campaignRows, dayRows, inboxRows, inboxReviewRows] = await Promise.all([
      prisma.$queryRaw<CampaignRow[]>(Prisma.sql`
        SELECT c.id, c.name, c.status, c."accountId" AS "accountId", c."userId" AS "userId", c."createdAt" AS "createdAt",
          COUNT(p.id)::int AS prospects,
          COUNT(p.id) FILTER (WHERE p.status IN ('PENDING', 'PROCESSING'))::int AS queued,
          COUNT(p.id) FILTER (WHERE p.status = 'INVITED')::int AS invited,
          COUNT(p.id) FILTER (WHERE p.status = 'FAILED')::int AS failed,
          COUNT(p.id) FILTER (WHERE p.status = 'REVIEW_REQUIRED')::int AS "reviewRequired",
          COUNT(p.id) FILTER (WHERE p."sentAt" >= ${start} AND p."sentAt" < ${end})::int AS sent,
          COUNT(p.id) FILTER (WHERE p."sentAt" >= ${start} AND p."sentAt" < ${end} AND p.status = 'ACCEPTED')::int AS "acceptedFromSent",
          COUNT(p.id) FILTER (WHERE p."acceptedAt" >= ${start} AND p."acceptedAt" < ${end})::int AS accepted,
          COUNT(p.id) FILTER (WHERE p."followUpSentAt" >= ${start} AND p."followUpSentAt" < ${end})::int AS "followUps"
        FROM "Campaign" c LEFT JOIN "CampaignProspect" p ON p."campaignId" = c.id
        ${accountFilter}
        GROUP BY c.id
        ORDER BY c."createdAt" DESC
      `),
      prisma.$queryRaw<DayRow[]>(Prisma.sql`
        SELECT to_char(events.day, 'YYYY-MM-DD') AS date,
          SUM(events.sent)::int AS sent, SUM(events.accepted)::int AS accepted
        FROM (
          SELECT p."sentAt"::date AS day, 1 AS sent, 0 AS accepted
          FROM "CampaignProspect" p JOIN "Campaign" c ON c.id = p."campaignId"
          WHERE p."sentAt" >= ${start} AND p."sentAt" < ${end} ${eventAccountFilter}
          UNION ALL
          SELECT p."acceptedAt"::date AS day, 0 AS sent, 1 AS accepted
          FROM "CampaignProspect" p JOIN "Campaign" c ON c.id = p."campaignId"
          WHERE p."acceptedAt" >= ${start} AND p."acceptedAt" < ${end} ${eventAccountFilter}
        ) events GROUP BY events.day ORDER BY events.day
      `),
      prisma.suggestedReply.groupBy({
        by: ['linkedInAccountId', 'userId', 'status'],
        where: { createdAt: { gte: start, lt: end } },
        _count: { _all: true }
      }),
      prisma.suggestedReply.groupBy({
        by: ['linkedInAccountId', 'userId'],
        where: { crmReviewStatus: 'PENDING' },
        _count: { _all: true }
      })
    ]);

    const attributedCampaigns = campaignRows.map(campaign => ({
      ...campaign,
      effectiveAccountId: campaign.accountId || defaultAccountByUser.get(campaign.userId) || null
    }));
    const attributedAccount = (row: { linkedInAccountId: string | null; userId: string }) =>
      row.linkedInAccountId || defaultAccountByUser.get(row.userId) || null;
    const inScope = (row: { linkedInAccountId: string | null; userId: string }) =>
      !accountId || accountId === 'ALL' || attributedAccount(row) === accountId;
    const inbox = inboxRows.filter(inScope).reduce((counts, row) => {
      counts.records += row._count._all;
      if (row.status === 'REPLIED') counts.sentReplies += row._count._all;
      return counts;
    }, { records: 0, sentReplies: 0 });
    const needsInboxReview = inboxReviewRows.filter(inScope).reduce((sum, row) => sum + row._count._all, 0);

    const campaignSummary = attributedCampaigns.reduce((summary, campaign) => {
      summary.sent += campaign.sent;
      summary.acceptedFromSent += campaign.acceptedFromSent;
      summary.accepted += campaign.accepted;
      summary.followUps += campaign.followUps;
      summary.queued += campaign.queued;
      summary.invited += campaign.invited;
      summary.failed += campaign.failed;
      summary.reviewRequired += campaign.reviewRequired;
      if (campaign.status === 'RUNNING') summary.running++;
      return summary;
    }, { sent: 0, acceptedFromSent: 0, accepted: 0, followUps: 0, queued: 0, invited: 0, failed: 0, reviewRequired: 0, running: 0 });

    const dayMap = new Map(dayRows.map(row => [row.date, row]));
    const daily = Array.from({ length: days }, (_, index) => {
      const date = new Date(start.getTime() + index * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const row = dayMap.get(date);
      return { date, sent: row?.sent || 0, accepted: row?.accepted || 0 };
    });

    const senders = accounts.filter(account => !accountId || accountId === 'ALL' || account.id === accountId).map(account => {
      const owned = attributedCampaigns.filter(campaign => campaign.effectiveAccountId === account.id);
      return {
        id: account.id, name: account.name, username: account.username, status: account.status,
        campaigns: owned.length, running: owned.filter(campaign => campaign.status === 'RUNNING').length,
        sent: owned.reduce((sum, campaign) => sum + campaign.sent, 0),
        acceptedFromSent: owned.reduce((sum, campaign) => sum + campaign.acceptedFromSent, 0),
        reviewRequired: owned.reduce((sum, campaign) => sum + campaign.reviewRequired, 0),
        inboxRecords: inboxRows.filter(row => attributedAccount(row) === account.id).reduce((sum, row) => sum + row._count._all, 0)
      };
    });
    return res.json({
      generatedAt: now, start, end, days,
      summary: { ...campaignSummary, campaigns: attributedCampaigns.length, accounts: senders.length, inboxRecords: inbox.records, sentReplies: inbox.sentReplies, needsInboxReview },
      daily,
      senders,
      campaigns: attributedCampaigns.slice(0, 200).map(({ userId: _userId, ...campaign }) => campaign),
      campaignTotal: attributedCampaigns.length
    });
  } catch (error: any) {
    console.error('Admin dashboard error:', error);
    return res.status(500).json({ error: error.message || 'Failed to load the admin dashboard.' });
  }
});

router.get('/leads', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const query = asText(req.query.q, 200)?.toLowerCase();
    const status = asText(req.query.status, 60);
    const accountId = asText(req.query.accountId, 100);
    const page = Math.max(1, Number(req.query.page) || 1);
    const take = Math.min(100, Math.max(10, Number(req.query.limit) || 50));
    const where: any = {
      ...(status && status !== 'ALL' ? { status } : {}),
      ...(accountId && accountId !== 'ALL' ? { accountId } : {})
    };
    if (query) {
      where.OR = ['firstName', 'lastName', 'fullName', 'company', 'jobTitle', 'email', 'linkedinUrl', 'city', 'country']
        .map((field) => ({ [field]: { contains: query, mode: 'insensitive' } }));
    }
    const [total, leads] = await Promise.all([
      prisma.crmLead.count({ where }),
      prisma.crmLead.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * take,
        take,
        include: {
          import: { select: { id: true, fileName: true, createdAt: true } },
          campaignProspects: {
            select: { id: true, status: true, errorMessage: true, sentAt: true, acceptedAt: true, campaign: { select: { id: true, name: true, status: true } } },
            orderBy: { createdAt: 'desc' },
            take: 1
          }
        }
      })
    ]);
    return res.json({ total, page, pageSize: take, leads });
  } catch (error: any) {
    console.error('Admin CRM lead listing error:', error);
    return res.status(500).json({ error: error.message || 'Failed to load CRM leads.' });
  }
});

// Deleting a CRM lead does not delete a CampaignProspect snapshot. That preserves records of
// outreach already queued or sent, while letting an administrator remove bad source data from
// the reusable lead inbox. Active campaign work remains protected.
router.delete('/leads/:leadId', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const lead = await prisma.crmLead.findUnique({
      where: { id: req.params.leadId },
      include: { campaignProspects: { select: { status: true } } }
    });
    if (!lead) return res.status(404).json({ error: 'CRM lead not found.' });
    if (lead.campaignProspects.some((prospect) => ['PENDING', 'PROCESSING', 'INVITED'].includes(prospect.status))) {
      return res.status(409).json({ error: 'Pause or finish the campaign work for this lead before deleting its CRM record.' });
    }
    await prisma.crmLead.delete({ where: { id: lead.id } });
    await prisma.adminActivity.create({
      data: { accountId: lead.accountId, type: 'LEAD_DELETED', message: `CRM lead ${lead.fullName || lead.email || lead.linkedinUrl || lead.id} was deleted.` }
    });
    return res.status(204).send();
  } catch (error: any) {
    console.error('Admin CRM lead delete error:', error);
    return res.status(500).json({ error: error.message || 'Failed to delete CRM lead.' });
  }
});

router.get('/imports', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const imports = await prisma.crmImport.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
    return res.json(imports);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to load import history.' });
  }
});

router.post('/imports', async (req: AuthenticatedRequest, res: Response) => {
  const { fileName, ownerUserId, accountId, leads } = req.body || {};
  if (!ownerUserId || !Array.isArray(leads) || leads.length === 0) {
    return res.status(400).json({ error: 'Choose an owner and include at least one mapped lead.' });
  }
  if (leads.length > MAX_IMPORT_ROWS) {
    return res.status(400).json({ error: `An import can contain up to ${MAX_IMPORT_ROWS.toLocaleString()} rows.` });
  }

  try {
    const [owner, account] = await Promise.all([
      prisma.user.findUnique({ where: { id: ownerUserId }, select: { id: true } }),
      accountId ? prisma.linkedInAccount.findUnique({ where: { id: accountId }, select: { id: true, userId: true, status: true } }) : null
    ]);
    if (!owner) return res.status(404).json({ error: 'The selected platform owner was not found.' });
    if (account && account.userId !== ownerUserId) return res.status(409).json({ error: 'The selected account belongs to a different platform owner.' });
    if (account?.status === 'ARCHIVED') return res.status(409).json({ error: 'Archived accounts cannot receive imported leads.' });

    const prepared = [] as any[];
    let invalidCount = 0;
    const inFileKeys = new Set<string>();
    let duplicateCount = 0;
    for (const row of leads) {
      if (!row || typeof row !== 'object') { invalidCount++; continue; }
      const candidate = row as Record<string, unknown>;
      const firstName = asText(candidate.firstName);
      const lastName = asText(candidate.lastName);
      const fullName = asText(candidate.fullName) || [firstName, lastName].filter(Boolean).join(' ') || null;
      const company = asText(candidate.company);
      const email = asText(candidate.email)?.toLowerCase() || null;
      const phone = asText(candidate.phone);
      const linkedinUrl = normalizeLinkedinUrl(candidate.linkedinUrl);
      // A completely empty row is invalid. A real contact without LinkedIn stays in the CRM
      // as NEEDS_LINKEDIN so it can be enriched later rather than disappearing during import.
      if (!fullName && !company && !email && !phone && !linkedinUrl) { invalidCount++; continue; }
      const normalized = {
        firstName, lastName, fullName, company, email, phone, linkedinUrl,
        jobTitle: asText(candidate.jobTitle), city: asText(candidate.city), state: asText(candidate.state),
        country: asText(candidate.country), zipcode: asText(candidate.zipcode), website: asText(candidate.website, 1_000),
        industry: asText(candidate.industry), source: asText(candidate.source), rawData: candidate.rawData && typeof candidate.rawData === 'object' ? JSON.stringify(candidate.rawData) : asText(candidate.rawData, 20_000)
      };
      const dedupeKey = leadKey(normalized);
      if (inFileKeys.has(dedupeKey)) { duplicateCount++; continue; }
      inFileKeys.add(dedupeKey);
      prepared.push({ ...normalized, dedupeKey, status: linkedinUrl ? 'NEW' : 'NEEDS_LINKEDIN' });
    }

    const existingKeys = prepared.length ? await prisma.crmLead.findMany({ where: { dedupeKey: { in: prepared.map((lead) => lead.dedupeKey) } }, select: { dedupeKey: true } }) : [];
    const existingKeySet = new Set(existingKeys.map((lead) => lead.dedupeKey));
    const rowsToCreate = prepared.filter((lead) => !existingKeySet.has(lead.dedupeKey));
    duplicateCount += prepared.length - rowsToCreate.length;

    const importRecord = await prisma.crmImport.create({
      data: {
        fileName: asText(fileName, 500) || 'Untitled import', ownerUserId, accountId: account?.id || null,
        totalRows: leads.length, importedCount: rowsToCreate.length, duplicateCount, invalidCount
      }
    });
    if (rowsToCreate.length) {
      await prisma.crmLead.createMany({
        data: rowsToCreate.map((lead) => ({ ...lead, importId: importRecord.id, ownerUserId, accountId: account?.id || null }))
      });
    }
    await prisma.adminActivity.create({
      data: {
        accountId: account?.id || null,
        type: 'LEADS_IMPORTED',
        message: `${rowsToCreate.length} leads imported from ${importRecord.fileName}. ${duplicateCount} duplicates and ${invalidCount} empty rows were skipped.`,
        metadata: JSON.stringify({ importId: importRecord.id, totalRows: leads.length, importedCount: rowsToCreate.length, duplicateCount, invalidCount })
      }
    });
    return res.status(201).json({ import: importRecord, importedCount: rowsToCreate.length, duplicateCount, invalidCount });
  } catch (error: any) {
    console.error('Admin CRM import error:', error);
    return res.status(500).json({ error: error.message || 'Failed to import CRM leads.' });
  }
});

router.get('/campaigns', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const campaigns = await prisma.campaign.findMany({
      include: {
        user: { select: { id: true, name: true, email: true } },
        linkedInAccount: { select: { id: true, name: true, username: true, status: true } },
        prospects: { select: { status: true } }
      },
      orderBy: { createdAt: 'desc' },
      take: 200
    });
    return res.json(campaigns.map((campaign) => ({
      ...campaign,
      counts: countStatuses(campaign.prospects),
      prospects: undefined
    })));
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to load CRM campaigns.' });
  }
});

router.get('/campaigns/:campaignId/reviews', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const campaign = await prisma.campaign.findUnique({
      where: { id: req.params.campaignId },
      select: { id: true, name: true, accountId: true }
    });
    if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });
    const where = { campaignId: campaign.id, status: 'REVIEW_REQUIRED' };
    const [total, prospects] = await Promise.all([
      prisma.campaignProspect.count({ where }),
      prisma.campaignProspect.findMany({
        where,
        select: { id: true, firstName: true, lastName: true, linkedinUrl: true, errorMessage: true, lastAttempt: true },
        orderBy: { createdAt: 'asc' },
        take: 100
      })
    ]);
    return res.json({ campaign, total, prospects: prospects.map(prospect => ({ ...prospect, linkedinUrl: normalizeLinkedinProfileUrl(prospect.linkedinUrl), errorMessage: safeOperationsMessage(prospect.errorMessage) || null })) });
  } catch (error: any) {
    console.error('Admin campaign review list error:', error);
    return res.status(500).json({ error: 'Failed to load invitation reviews.' });
  }
});

router.post('/campaigns/:campaignId/reviews/:prospectId', async (req: AuthenticatedRequest, res: Response) => {
  const decision = req.body?.decision;
  if (req.body?.confirmedOnLinkedIn !== true || !['NOT_SENT', 'INVITED', 'ACCEPTED'].includes(decision)) {
    return res.status(400).json({ error: 'Check LinkedIn first, then confirm NOT_SENT, INVITED, or ACCEPTED.' });
  }
  try {
    const prospect = await prisma.campaignProspect.findFirst({
      where: { id: req.params.prospectId, campaignId: req.params.campaignId },
      include: { campaign: { select: { id: true, userId: true, accountId: true } } }
    });
    if (!prospect) return res.status(404).json({ error: 'Invitation not found in this campaign.' });
    if (prospect.status !== 'REVIEW_REQUIRED') return res.status(409).json({ error: 'This invitation no longer needs review.' });
    const effectiveAccountId = prospect.campaign.accountId ||
      (await prisma.linkedInAccount.findFirst({ where: { userId: prospect.campaign.userId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } }))?.id || null;
    const saved = await reconcileInvitation(prospect, decision as InvitationDecision, {
      accountId: effectiveAccountId,
      message: `An administrator checked LinkedIn and marked ${prospect.firstName || 'a prospect'} ${decision}.`
    });
    if (!saved) return res.status(409).json({ error: 'Invitation state changed. Refresh before retrying.' });
    addCampaignLog(prospect.campaignId, `Admin reviewed invitation for ${prospect.firstName || 'prospect'}: ${decision}.`);
    await broadcastCampaignUpdates(prospect.campaignId, prospect.campaign.userId);
    return res.json(saved);
  } catch (error: any) {
    console.error('Admin invitation reconciliation error:', error);
    return res.status(500).json({ error: 'Failed to save the invitation review.' });
  }
});

router.post('/campaigns', async (req: AuthenticatedRequest, res: Response) => {
  const { accountId, name, leadIds, dailyLimit, workingDays, workingHours, randomDelay, timezone, maxPending, messageOption, messageTemplate, followUpEnabled, followUpDelayDays, followUpOption, followUpTemplate, warmUpEnabled, warmUpWaitHours } = req.body || {};
  if (!accountId || !Array.isArray(leadIds) || leadIds.length === 0) {
    return res.status(400).json({ error: 'Choose an account and at least one lead to create a campaign.' });
  }
  if (leadIds.length > MAX_IMPORT_ROWS) return res.status(400).json({ error: 'Too many selected leads.' });
  if (workingHours && !HOURS_PATTERN.test(workingHours)) return res.status(400).json({ error: 'Working hours must use HH:MM-HH:MM.' });
  if (messageOption && !['NONE', 'CUSTOM', 'AI'].includes(messageOption)) return res.status(400).json({ error: 'Invalid invitation message option.' });
  if (followUpOption && !['NONE', 'CUSTOM', 'AI'].includes(followUpOption)) return res.status(400).json({ error: 'Invalid follow-up message option.' });

  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: accountId } });
    if (!account || account.status === 'ARCHIVED') return res.status(409).json({ error: 'Choose an active managed LinkedIn account.' });
    const uniqueLeadIds = [...new Set(leadIds.map((id: unknown) => String(id)))];
    const leads = await prisma.crmLead.findMany({
      where: { id: { in: uniqueLeadIds }, ownerUserId: account.userId, linkedinUrl: { not: null } },
      select: { id: true, linkedinUrl: true, firstName: true, lastName: true, company: true, jobTitle: true, email: true, city: true, rawData: true,
        campaignProspects: { where: { status: { in: ['PENDING', 'PROCESSING', 'INVITED'] } }, select: { id: true }, take: 1 } }
    });
    const usableLeads = leads.filter((lead) => lead.linkedinUrl && lead.campaignProspects.length === 0);
    if (!usableLeads.length) return res.status(409).json({ error: 'None of the selected leads are available. They need a LinkedIn profile and cannot already be queued or invited.' });

    const campaign = await prisma.campaign.create({
      data: {
        userId: account.userId, accountId: account.id, name: asText(name, 200) || `CRM campaign ${new Date().toLocaleDateString('en-CA')}`,
        status: 'PAUSED', dailyLimit: clampDailyLimit(dailyLimit ?? account.dailyLimit),
        workingDays: asText(workingDays, 100) || account.workingDays,
        workingHours: asText(workingHours, 20) || account.workingHours,
        randomDelay: clamp(randomDelay, MIN_RANDOM_DELAY_SECONDS, MAX_RANDOM_DELAY_SECONDS, 60),
        timezone: asText(timezone, 100) || account.timezone,
        maxPending: clamp(maxPending, 1, 500, 100),
        messageOption: messageOption || 'NONE', messageTemplate: asText(messageTemplate, 2_000),
        followUpEnabled: Boolean(followUpEnabled), followUpDelayDays: clamp(followUpDelayDays, 1, 90, 3),
        followUpOption: followUpOption || 'NONE', followUpTemplate: asText(followUpTemplate, 2_000),
        warmUpEnabled: Boolean(warmUpEnabled), warmUpWaitHours: clampWarmUpWaitHours(warmUpWaitHours)
      }
    });
    await prisma.campaignProspect.createMany({
      data: usableLeads.map((lead) => ({
        campaignId: campaign.id, crmLeadId: lead.id, linkedinUrl: lead.linkedinUrl!, firstName: lead.firstName, lastName: lead.lastName,
        company: lead.company, jobTitle: lead.jobTitle, email: lead.email, location: lead.city, customFields: lead.rawData, status: 'PENDING'
      }))
    });
    await prisma.crmLead.updateMany({ where: { id: { in: usableLeads.map((lead) => lead.id) } }, data: { accountId: account.id, status: 'QUEUED', lastError: null } });
    await prisma.adminActivity.create({
      data: { accountId: account.id, campaignId: campaign.id, type: 'CAMPAIGN_CREATED', message: `${campaign.name} was created with ${usableLeads.length} selected CRM leads and is paused for review.` }
    });
    return res.status(201).json({ campaign, includedCount: usableLeads.length, skippedCount: uniqueLeadIds.length - usableLeads.length });
  } catch (error: any) {
    console.error('Admin CRM campaign create error:', error);
    return res.status(500).json({ error: error.message || 'Failed to create campaign.' });
  }
});

router.patch('/campaigns/:campaignId/status', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const outcome = await changeCampaignStatus(req.params.campaignId, req.body?.status);
    if (!outcome.ok) return res.status(outcome.httpStatus).json({ error: outcome.error });
    return res.json(outcome.campaign);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to update campaign status.' });
  }
});

// Bulk Start/Pause. Each campaign goes through exactly the single-campaign logic above, one at a
// time, so every safety check (transition, connected account, Company mode, pending review)
// applies per id. Partial success is expected and reported per campaign.
router.post('/campaigns/bulk-status', authRateLimit('admin-mutation'), async (req: AuthenticatedRequest, res: Response) => {
  const { campaignIds, status } = req.body || {};
  if (!Array.isArray(campaignIds) || campaignIds.length < 1 || campaignIds.length > 100 || !campaignIds.every(id => typeof id === 'string' && id.trim() && id.length <= 100)) {
    return res.status(400).json({ error: 'campaignIds must be a list of 1 to 100 campaign IDs.' });
  }
  if (!['RUNNING', 'PAUSED'].includes(status)) return res.status(400).json({ error: 'Campaign status must be RUNNING or PAUSED.' });
  const results: Array<{ campaignId: string; ok: boolean; status?: string; error?: string }> = [];
  for (const campaignId of [...new Set(campaignIds as string[])]) {
    try {
      const outcome = await changeCampaignStatus(campaignId, status);
      results.push(outcome.ok ? { campaignId, ok: true, status: outcome.campaign.status } : { campaignId, ok: false, error: outcome.error });
    } catch (error) {
      console.error('Admin bulk campaign status error:', error);
      results.push({ campaignId, ok: false, error: 'Failed to update campaign status.' });
    }
  }
  return res.json({ results });
});

// A single reversible control for an account emergency stop. It changes only local campaign
// states; it does not delete prospects or make any LinkedIn-side change.
router.post('/accounts/:accountId/campaigns/pause', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const account = await prisma.linkedInAccount.findUnique({ where: { id: req.params.accountId }, select: { id: true, name: true } });
    if (!account) return res.status(404).json({ error: 'Managed account not found.' });
    const paused = await prisma.campaign.updateMany({ where: { accountId: account.id, status: 'RUNNING' }, data: { status: 'PAUSED' } });
    await prisma.adminActivity.create({
      data: { accountId: account.id, type: 'ACCOUNT_CAMPAIGNS_PAUSED', message: paused.count ? `${paused.count} running campaign${paused.count === 1 ? '' : 's'} were paused for ${account.name}.` : `No running campaigns needed to be paused for ${account.name}.` }
    });
    return res.json({ pausedCount: paused.count, message: paused.count ? `${paused.count} campaign${paused.count === 1 ? '' : 's'} paused for ${account.name}.` : `No campaigns were running for ${account.name}.` });
  } catch (error: any) {
    console.error('Admin account campaign pause error:', error);
    return res.status(500).json({ error: error.message || 'Failed to pause the account campaigns.' });
  }
});

// Only campaigns with no invitation or acceptance record can be deleted. This prevents a
// cleanup action from erasing the evidence needed to understand a live or completed outreach.
router.delete('/campaigns/:campaignId', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const campaign = await prisma.campaign.findUnique({
      where: { id: req.params.campaignId },
      include: { prospects: { select: { status: true, crmLeadId: true } } }
    });
    if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });
    if (campaign.status === 'RUNNING') return res.status(409).json({ error: 'Pause the campaign before deleting it.' });
    if (campaign.prospects.some((prospect) => ['PROCESSING', 'INVITED', 'ACCEPTED', 'REVIEW_REQUIRED'].includes(prospect.status))) {
      return res.status(409).json({ error: 'This campaign has active or sent outreach and cannot be deleted. Pause it instead.' });
    }
    // Deleting would cascade today's sends out of the account daily budget.
    const deletionBlocker = await campaignDeletionBlocker(campaign);
    if (deletionBlocker) return res.status(409).json({ error: deletionBlocker });
    const name = campaign.name;
    const accountId = campaign.accountId;
    const crmLeadIds = campaign.prospects.map((prospect) => prospect.crmLeadId).filter((id): id is string => !!id);
    await prisma.campaign.delete({ where: { id: campaign.id } });
    if (crmLeadIds.length) {
      await prisma.crmLead.updateMany({ where: { id: { in: crmLeadIds } }, data: { status: 'NEW' } });
    }
    await prisma.adminActivity.create({ data: { accountId, type: 'CAMPAIGN_DELETED', message: `${name} was deleted before any invitation was sent.` } });
    return res.status(204).send();
  } catch (error: any) {
    console.error('Admin CRM campaign delete error:', error);
    return res.status(500).json({ error: error.message || 'Failed to delete campaign.' });
  }
});

router.get('/inbox', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const accountId = asText(req.query.accountId, 100);
    const reviewStatus = asText(req.query.reviewStatus, 60);
    const query = asText(req.query.q, 200);
    const offset = clamp(req.query.offset, 0, 100_000, 0);
    const where: Prisma.SuggestedReplyWhereInput = {};
    if (reviewStatus && reviewStatus !== 'ALL') where.crmReviewStatus = reviewStatus;
    if (query) where.OR = ['senderName', 'linkedinUrl', 'conversationText', 'company'].map(field => ({ [field]: { contains: query, mode: 'insensitive' } }));
    if (accountId && accountId !== 'ALL') {
      const account = await prisma.linkedInAccount.findUnique({ where: { id: accountId }, select: { id: true, userId: true, createdAt: true } });
      if (!account) return res.status(404).json({ error: 'Account not found.' });
      const firstAccount = await prisma.linkedInAccount.findFirst({ where: { userId: account.userId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } });
      where.AND = [{ OR: [
        { linkedInAccountId: account.id },
        ...(firstAccount?.id === account.id ? [{ linkedInAccountId: null, userId: account.userId }] : [])
      ] }];
    }
    const replies = await prisma.suggestedReply.findMany({
      where,
      include: { user: { select: { id: true, name: true, email: true, linkedInAccounts: { select: { id: true, name: true, username: true }, orderBy: { createdAt: 'asc' } } } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: offset,
      take: 251
    });
    const rows = replies.slice(0, 250).map((reply) => {
      const account = reply.linkedInAccountId ? reply.user.linkedInAccounts.find((item) => item.id === reply.linkedInAccountId) : reply.user.linkedInAccounts[0];
      return { ...reply, account: account || null, linkedInAccountId: reply.linkedInAccountId || account?.id || null, user: { id: reply.user.id, name: reply.user.name, email: reply.user.email } };
    });
    res.setHeader('X-Has-More', replies.length > 250 ? 'true' : 'false');
    return res.json(rows);
  } catch (error: any) {
    console.error('Admin CRM inbox error:', error);
    return res.status(500).json({ error: error.message || 'Failed to load the shared inbox.' });
  }
});

// Inbox review changes only the local CRM record. It never sends, edits, or deletes the
// underlying LinkedIn message; the status simply lets the team track its review decision.
router.patch('/inbox/:replyId', async (req: AuthenticatedRequest, res: Response) => {
  const crmReviewStatus = req.body?.crmReviewStatus;
  if (!['PENDING', 'REVIEWED'].includes(crmReviewStatus)) {
    return res.status(400).json({ error: 'CRM review status must be PENDING or REVIEWED.' });
  }
  try {
    const reply = await prisma.suggestedReply.update({ where: { id: req.params.replyId }, data: { crmReviewStatus } });
    await prisma.adminActivity.create({
      data: {
        accountId: reply.linkedInAccountId,
        type: 'INBOX_REVIEW_UPDATED',
        message: `Inbox record for ${reply.senderName} was marked ${crmReviewStatus.toLowerCase()} in the CRM. No LinkedIn message was changed.`
      }
    });
    return res.json(reply);
  } catch (error: any) {
    if (error.code === 'P2025') return res.status(404).json({ error: 'Inbox record not found.' });
    console.error('Admin CRM inbox update error:', error);
    return res.status(500).json({ error: error.message || 'Failed to update inbox record.' });
  }
});

// This deletes the CRM copy only. LinkedIn conversations remain untouched in the selected
// browser account, which avoids a UI cleanup action changing a real external conversation.
router.delete('/inbox/:replyId', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const reply = await prisma.suggestedReply.findUnique({ where: { id: req.params.replyId } });
    if (!reply) return res.status(404).json({ error: 'Inbox record not found.' });
    if (['APPROVED', 'PROCESSING'].includes(reply.status)) {
      return res.status(409).json({ error: 'This reply is queued or processing. Wait for the delivery outcome before deleting its CRM record.' });
    }
    await prisma.suggestedReply.delete({ where: { id: reply.id } });
    await prisma.adminActivity.create({
      data: { accountId: reply.linkedInAccountId, type: 'INBOX_RECORD_DELETED', message: `Inbox CRM record for ${reply.senderName} was deleted. The LinkedIn conversation was not changed.` }
    });
    return res.status(204).send();
  } catch (error: any) {
    console.error('Admin CRM inbox delete error:', error);
    return res.status(500).json({ error: error.message || 'Failed to delete inbox record.' });
  }
});

const ACTIVITY_TYPE_PATTERN = /^[A-Z0-9_]{1,60}$/;

router.get('/activity', async (req: AuthenticatedRequest, res: Response) => {
  const { type, from, to, limit } = req.query;
  const filtered = [type, from, to, limit].some(value => value !== undefined && value !== '');
  const safeType = typeof type === 'string' && type ? type.trim().toUpperCase() : null;
  if (safeType && !ACTIVITY_TYPE_PATTERN.test(safeType)) return res.status(400).json({ error: 'Invalid activity type.' });
  const fromDay = from ? parseDay(from) : null;
  const toDay = to ? parseDay(to) : null;
  if (fromDay === undefined || toDay === undefined) return res.status(400).json({ error: 'Dates must use YYYY-MM-DD.' });
  if (fromDay && toDay && fromDay > toDay) return res.status(400).json({ error: 'The start date must be on or before the end date.' });
  const take = filtered ? clamp(limit, 1, 1_000, 200) : 200;
  try {
    const rows = await loadActivity({
      type: safeType, from: fromDay, to: toDay ? dayAfter(toDay) : null,
      perSource: filtered ? take : 150, limit: take
    });
    return res.json(rows);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to load CRM activity.' });
  }
});

const MAX_EXPORT_ROWS = 50_000;

router.get('/activity/export', async (req: AuthenticatedRequest, res: Response) => {
  const safeType = typeof req.query.type === 'string' && req.query.type ? req.query.type.trim().toUpperCase() : null;
  if (safeType && !ACTIVITY_TYPE_PATTERN.test(safeType)) return res.status(400).json({ error: 'Invalid activity type.' });
  const today = parseDay(formatDay(new Date()))!;
  const toDay = req.query.to ? parseDay(req.query.to) : today;
  const fromDay = req.query.from ? parseDay(req.query.from) : (toDay ? new Date(toDay.getTime() - 29 * 24 * 60 * 60 * 1000) : undefined);
  if (!fromDay || !toDay) return res.status(400).json({ error: 'Dates must use YYYY-MM-DD.' });
  if (fromDay > toDay) return res.status(400).json({ error: 'The start date must be on or before the end date.' });
  try {
    const rows = await loadActivity({ type: safeType, from: fromDay, to: dayAfter(toDay), perSource: MAX_EXPORT_ROWS, limit: MAX_EXPORT_ROWS });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="activity-${formatDay(fromDay)}-${formatDay(toDay)}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.send(activityCsv(rows));
  } catch (error: any) {
    console.error('Admin activity export error:', error);
    return res.status(500).json({ error: 'Failed to export activity.' });
  }
});

// Everything that needs an operator now, across campaigns, accounts, the worker and publishing.
router.get('/attention', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    return res.json(await buildAttentionReport());
  } catch (error) {
    console.error('Admin attention feed error:', error);
    return res.status(500).json({ error: 'Failed to load items needing attention.' });
  }
});

// Platform-wide emergency stop: pause all running/waiting campaigns and disable chat automation.
router.post('/emergency-stop', authRateLimit('admin-mutation'), async (req: AuthenticatedRequest, res: Response) => {
  const valid = validateEmergencyStop(req.body);
  if (!valid.ok) return res.status(400).json({ error: valid.error });
  try {
    return res.json(await emergencyStop(valid.reason, req.userId));
  } catch (error) {
    console.error('Admin emergency stop error:', error);
    return res.status(500).json({ error: 'Emergency stop failed. Pause campaigns per account and check the database.' });
  }
});

// Configuration report: booleans and non-secret numbers only.
router.get('/settings/status', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    return res.json(await buildSettingsStatus());
  } catch (error) {
    console.error('Admin settings status error:', error);
    return res.status(500).json({ error: 'Failed to load settings status.' });
  }
});

router.get('/search', async (req: AuthenticatedRequest, res: Response) => {
  const q = parseSearchQuery(req.query.q);
  if (!q) return res.status(400).json({ error: 'Search needs 2 to 100 characters.' });
  try {
    return res.json(await globalSearch(q));
  } catch (error) {
    console.error('Admin search error:', error);
    return res.status(500).json({ error: 'Search failed.' });
  }
});

export default router;
