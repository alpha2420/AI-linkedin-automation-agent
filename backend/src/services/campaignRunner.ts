import prisma from '../db';
import { executeLinkedinConnection, verifyProspectRelationship, verifySentConnectionRequests, verifyProspectConnections, executeFollowUpMessage, emitExecutionLog, logOutreachEvent } from './linkedinExecutor';
import { broadcastToUser } from './websocket';
import { reserveProspect, releaseProspect, recoverInterruptedJobs } from './queueManager';
import { sendNotification } from './notificationCenter';
import { withAccountLock, LockBusyError, LockLeaseLostError } from './accountLock';
import { processAccountChatAutomations } from './accountChatAutomation';
import { isWithinCampaignSchedule, validateCampaignSchedule } from './campaignSchedule';
import { hasRepeatedOutreachFailures, isImmediateInfrastructureFailure, isProxyFailure, pauseCampaignsForAccount } from './accountCampaignSafety';
import { inviteActivity, inviteAllowance } from './inviteBudget';
import { warmUpProspect, WarmUpBlockedError } from './warmUp';
import { likeBudget } from './engagement/budget';

// In-memory campaign logs cache for the live terminal
interface CampaignLog {
  campaignId: string;
  text: string;
  timestamp: string;
}

const campaignLogs: CampaignLog[] = [];

export function addCampaignLog(campaignId: string, text: string) {
  const logEntry = {
    campaignId,
    text,
    timestamp: new Date().toLocaleTimeString()
  };
  campaignLogs.push(logEntry);
  if (campaignLogs.length > 1000) {
    campaignLogs.shift();
  }
  console.log(`[Campaign ${campaignId}] ${text}`);
}

export function getCampaignLogs(campaignId: string): CampaignLog[] {
  return campaignLogs.filter(log => log.campaignId === campaignId);
}

const lastScheduleLog = new Map<string, number>();
const lastMaxPendingLog = new Map<string, number>();

export { campaignDayKey, dayBoundsInTimezone } from './dayBounds';
import { campaignDayKey, dayBoundsInTimezone } from './dayBounds';

export async function countCampaignSendsToday(campaignId: string, timezone: string): Promise<number> {
  const { start, end } = dayBoundsInTimezone(new Date(), timezone);
  return prisma.campaignProspect.count({ where: { campaignId, sentAt: { gte: start, lt: end } } });
}

/**
 * Campaigns that drive the same browser as `campaign`: its assigned account, plus legacy
 * unassigned campaigns when that account is the owner's default (oldest) account.
 */
export async function accountCampaignScope(campaign: { accountId: string | null; userId: string }) {
  const defaultAccount = await prisma.linkedInAccount.findFirst({ where: { userId: campaign.userId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } });
  const accountId = campaign.accountId || defaultAccount?.id || null;
  if (!accountId) return { accountId: null, userId: campaign.userId };
  return {
    OR: [
      { accountId },
      ...(defaultAccount?.id === accountId ? [{ accountId: null, userId: campaign.userId }] : [])
    ]
  };
}

/**
 * Deleting a campaign cascades its prospects, which would erase today's sends from the shared
 * account budget (delete + recreate would bypass the daily limit) and drop outstanding invites
 * from acceptance checks. Returns a refusal message, or null when deletion is safe.
 */
export async function campaignDeletionBlocker(campaign: { id: string; accountId: string | null; userId: string; timezone: string }): Promise<string | null> {
  const active = await prisma.campaignProspect.count({
    where: { campaignId: campaign.id, status: { in: ['PROCESSING', 'INVITED', 'REVIEW_REQUIRED'] } }
  });
  if (active > 0) {
    return 'This campaign has invitations that are in progress, outstanding, or awaiting review. Pause it instead of deleting it so their results and the account limit stay accurate.';
  }
  const account = campaign.accountId
    ? await prisma.linkedInAccount.findUnique({ where: { id: campaign.accountId }, select: { timezone: true } })
    : await prisma.linkedInAccount.findFirst({ where: { userId: campaign.userId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { timezone: true } });
  const now = new Date();
  const starts = [campaign.timezone || 'UTC', account?.timezone || 'UTC'].map(tz => {
    try { return dayBoundsInTimezone(now, tz).start.getTime(); } catch { return now.getTime() - 48 * 60 * 60 * 1000; }
  });
  const sentToday = await prisma.campaignProspect.count({
    where: { campaignId: campaign.id, sentAt: { gte: new Date(Math.min(...starts)) } }
  });
  if (sentToday > 0) {
    return 'This campaign sent invitations today, which count toward the LinkedIn account daily limit. Pause it now and delete it tomorrow.';
  }
  return null;
}

export async function accountSendBudget(campaign: { accountId: string | null; userId: string }) {
  const account = campaign.accountId
    ? await prisma.linkedInAccount.findUnique({ where: { id: campaign.accountId } })
    : await prisma.linkedInAccount.findFirst({ where: { userId: campaign.userId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  if (!account) return null;
  const defaultAccount = await prisma.linkedInAccount.findFirst({ where: { userId: campaign.userId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } });
  const timezone = account.timezone || 'UTC';
  const accountCampaigns = {
    OR: [
      { accountId: account.id },
      ...(defaultAccount?.id === account.id ? [{ accountId: null, userId: campaign.userId }] : [])
    ]
  };
  const reviewRequired = await prisma.campaignProspect.count({
    where: { status: 'REVIEW_REQUIRED', campaign: accountCampaigns }
  });
  // Counts every invite this account sent today and this week (campaigns, single invites,
  // Co-Pilot, lead finder), with the weekly cap, warm-up and low-acceptance slow-down applied.
  const allowance = inviteAllowance(account.dailyLimit, await inviteActivity(campaign.userId, account.id, timezone));
  return {
    accountId: account.id,
    accountStatus: account.status,
    count: allowance.today,
    limit: allowance.dailyLimit,
    week: allowance.week,
    weeklyLimit: allowance.weeklyLimit,
    weeklyFull: allowance.week >= allowance.weeklyLimit,
    slowedBecause: allowance.slowedBecause,
    timezone,
    reviewRequired,
    archived: account.status === 'ARCHIVED'
  };
}

// Lock to prevent overlapping campaign checks
let isProcessing = false;
let runnerInterval: NodeJS.Timeout | null = null;

// Graceful shutdown: once set, no new prospect or follow-up is started and pacing sleeps end
// early. The in-flight browser action is allowed to finish and record its outcome.
let stopRequested = false;
const stopWaiters = new Set<() => void>();

export function requestCampaignRunnerStop() {
  stopRequested = true;
  stopCampaignRunner();
  for (const wake of [...stopWaiters]) wake();
}

export function isCampaignRunnerStopping() {
  return stopRequested;
}

/** Resolves true once no tick is running, or false if `timeoutMs` passes first. */
export async function waitForCampaignRunnerIdle(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (isProcessing && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return !isProcessing;
}

function pacingSleep(ms: number): Promise<void> {
  if (stopRequested) return Promise.resolve();
  return new Promise(resolve => {
    const wake = () => {
      clearTimeout(timer);
      stopWaiters.delete(wake);
      resolve();
    };
    const timer = setTimeout(wake, ms);
    stopWaiters.add(wake);
  });
}

/**
 * Broadcasts campaign metrics and progress updates to user frontend
 */
export async function broadcastCampaignUpdates(campaignId: string, userId: string) {
  try {
    const total = await prisma.campaignProspect.count({ where: { campaignId } });
    const pending = await prisma.campaignProspect.count({ where: { campaignId, status: { in: ['PENDING', 'PROCESSING'] } } });
    const sent = await prisma.campaignProspect.count({ where: { campaignId, status: 'INVITED' } });
    const accepted = await prisma.campaignProspect.count({ where: { campaignId, status: 'ACCEPTED' } });
    const ignored = await prisma.campaignProspect.count({ where: { campaignId, status: 'IGNORED' } });
    const failed = await prisma.campaignProspect.count({ where: { campaignId, status: 'FAILED' } });
    const reviewRequired = await prisma.campaignProspect.count({ where: { campaignId, status: 'REVIEW_REQUIRED' } });

    // FAILED rows never reached LinkedIn as an invitation; they are not part of the denominator.
    const totalOutbound = sent + accepted + ignored;
    const successRate = totalOutbound > 0 ? Math.round((accepted / totalOutbound) * 100) : 0;
    const processed = total - pending - reviewRequired;
    const progressPercent = total > 0 ? Math.round((processed / total) * 100) : 0;

    // Estimate completion date
    const campaign = await prisma.campaign.findUnique({ where: { id: campaignId } });
    const dailyRate = campaign?.dailyLimit || 15;
    const daysEstimated = Math.ceil(pending / dailyRate);
    const estCompletionDate = new Date();
    estCompletionDate.setDate(estCompletionDate.getDate() + daysEstimated);

    const metrics = {
      total,
      sent,
      accepted,
      ignored,
      failed,
      reviewRequired,
      pending,
      successRate,
      progressPercent,
      daysEstimated,
      estimatedCompletion: reviewRequired > 0 ? 'Review required' : pending > 0 ? estCompletionDate.toLocaleDateString() : 'Completed'
    };

    broadcastToUser(userId, 'campaign.progress', {
      campaignId,
      progressPercent
    });

    broadcastToUser(userId, 'campaign.updated', {
      campaignId,
      status: campaign?.status || 'PAUSED',
      metrics
    });
  } catch (e) {
    console.error('[Campaign Broadcast] Failed to fetch metrics:', e);
  }
}

/**
 * Main worker loop that runs periodically to process pending prospects
 */
export async function countCampaignWarmUpsToday(campaignId: string, timezone: string): Promise<number> {
  const { start, end } = dayBoundsInTimezone(new Date(), timezone);
  return prisma.campaignProspect.count({ where: { campaignId, warmedAt: { gte: start, lt: end } } });
}

/**
 * Likes left today on the LinkedIn account `campaign` drives. One budget shared with the feed
 * engagement autopilot (see engagement/budget.ts), so warm-up and feed likes add up.
 */
export async function accountLikesRemaining(campaign: { accountId: string | null; userId: string }, timezone: string): Promise<number> {
  const likes = await likeBudget({ userId: campaign.userId, accountId: campaign.accountId, timezone });
  return likes.remaining;
}

const lastWarmUpWaitLog = new Map<string, number>();

/**
 * With warm-up on and nobody ready to invite: warm up the next person (visit + like), within
 * the campaign's daily limit. Returns true when this tick was used up (a warm-up ran, or
 * people are warmed up and waiting for their invite), false when nothing is left to do.
 */
async function runNextWarmUp(
  campaign: { id: string; userId: string; accountId: string | null; dailyLimit: number; warmUpWaitHours: number; randomDelay: number },
  timezone: string,
  accountBudget: Awaited<ReturnType<typeof accountSendBudget>>
): Promise<boolean> {
  const waiting = await prisma.campaignProspect.count({ where: { campaignId: campaign.id, status: 'PENDING', warmedAt: { not: null } } });
  const next = await prisma.campaignProspect.findFirst({
    where: { campaignId: campaign.id, status: 'PENDING', warmedAt: null },
    orderBy: { createdAt: 'asc' }
  });
  const warmedToday = next ? await countCampaignWarmUpsToday(campaign.id, timezone) : 0;
  if (!next || warmedToday >= campaign.dailyLimit) {
    if (!waiting && !next) return false;
    const now = Date.now();
    if (now - (lastWarmUpWaitLog.get(campaign.id) || 0) > 10 * 60 * 1000) {
      lastWarmUpWaitLog.set(campaign.id, now);
      addCampaignLog(campaign.id, next
        ? `${warmedToday} people warmed up today (the campaign's daily limit). More warm-ups tomorrow; invites go out ${campaign.warmUpWaitHours}h after each visit.`
        : `${waiting} warmed-up ${waiting === 1 ? 'person is' : 'people are'} waiting for the ${campaign.warmUpWaitHours}h gap before their invite.`);
    }
    return true;
  }

  if (!reserveProspect(next.id)) return true;
  const name = `${next.firstName || ''} ${next.lastName || ''}`.trim() || 'this person';
  try {
    const outcome = await withAccountLock(campaign.accountId || campaign.userId, async () => {
      // Re-check under the lock: a pause or another worker may have changed the row.
      const fresh = await prisma.campaignProspect.findUnique({ where: { id: next.id }, select: { status: true, warmedAt: true } });
      if (!fresh || fresh.status !== 'PENDING' || fresh.warmedAt) return null;
      // Read the shared like budget under the lock: a feed-engagement run holding the lock may
      // have used likes while this one waited.
      const likesLeft = await accountLikesRemaining(campaign, accountBudget?.timezone || timezone);
      emitExecutionLog(campaign.userId, campaign.id, `Warming up ${name}: visiting their profile…`);
      return warmUpProspect(next.id, { allowLike: likesLeft > 0 });
    });
    if (!outcome) return true;
    const updated = await prisma.campaignProspect.update({
      where: { id: next.id },
      data: { warmedAt: new Date(), warmUpResult: outcome.result }
    });
    addCampaignLog(campaign.id, `${name}: ${outcome.detail} Invite in about ${campaign.warmUpWaitHours}h.`);
    await logOutreachEvent(campaign.userId, campaign.id, next.id, 'WARMUP', `${outcome.result}: ${outcome.detail}`);
    broadcastToUser(campaign.userId, 'prospect.updated', { campaignId: campaign.id, prospect: updated });
    await broadcastCampaignUpdates(campaign.id, campaign.userId);
  } catch (err: any) {
    if (err instanceof LockBusyError) return true; // account busy; nothing happened, try later
    if (err instanceof WarmUpBlockedError) {
      const loggedOut = err.code === 'SESSION_LOGGED_OUT';
      if (accountBudget) await pauseCampaignsForAccount(accountBudget.accountId, campaign.userId, loggedOut).catch(() => []);
      await prisma.campaign.updateMany({ where: { id: campaign.id, status: { in: ['RUNNING', 'WAITING'] } }, data: { status: 'PAUSED' } });
      addCampaignLog(campaign.id, `Campaign paused during a warm-up visit: ${err.message}`);
      await sendNotification(campaign.userId, campaign.id, 'CAMPAIGN_FAILED', loggedOut
        ? 'Campaign paused: LinkedIn signed this account out during a warm-up visit. Sign in again, then resume.'
        : 'Campaign paused: LinkedIn asked for a security check during a warm-up visit. Solve it in the browser, then resume.');
      await broadcastCampaignUpdates(campaign.id, campaign.userId);
      return true;
    }
    // The warm-up is a nice-to-have: if it fails, the invite still goes out normally.
    await prisma.campaignProspect.updateMany({ where: { id: next.id, status: 'PENDING', warmedAt: null }, data: { warmedAt: new Date(), warmUpResult: 'FAILED' } }).catch(() => null);
    addCampaignLog(campaign.id, `Warm-up for ${name} did not work (${err?.message || 'unknown error'}). The invite will still be sent.`);
    await broadcastCampaignUpdates(campaign.id, campaign.userId);
  } finally {
    releaseProspect(next.id);
  }

  const delay = (campaign.randomDelay || 60) * (0.8 + Math.random() * 0.4);
  emitExecutionLog(campaign.userId, campaign.id, `Throttling: Sleeping for ${Math.round(delay)}s to simulate human behavior.`);
  await pacingSleep(delay * 1000);
  return true;
}

export async function processActiveCampaigns() {
  if (isProcessing || stopRequested) {
    return;
  }
  isProcessing = true;

  try {
    // 1. Fetch RUNNING campaigns and daily-limit WAITING campaigns. WAITING is an automatic
    // overnight state, not a terminal/manual-only pause; it must be reconsidered on every tick.
    const campaigns = await prisma.campaign.findMany({
      where: {
        status: { in: ['RUNNING', 'WAITING'] },
        user: { disabledAt: null },
        // Legacy campaigns without an assigned managed account retain their existing flow.
        // An assigned account in manual Company mode is excluded before any prospect is
        // reserved or browser navigation is attempted.
        OR: [
          // A legacy campaign resolves the user's default account, so it must pause while
          // any of that user's accounts is reserved for manual Company Page work.
          { accountId: null, user: { linkedInAccounts: { none: { companyWorkspaceActive: true } } } },
          { linkedInAccount: { is: { companyWorkspaceActive: false } } }
        ]
      }
    });

    for (const campaign of campaigns) {
      if (stopRequested) break;
      // The list was loaded before another campaign on this account may have paused
      // all siblings. Do not process a stale RUNNING object from that snapshot.
      const current = await prisma.campaign.findUnique({ where: { id: campaign.id }, select: { status: true } });
      if (!current || !['RUNNING', 'WAITING'].includes(current.status)) continue;
      const scheduleError = validateCampaignSchedule(campaign);
      if (scheduleError) {
        await prisma.campaign.updateMany({ where: { id: campaign.id, status: { in: ['RUNNING', 'WAITING'] } }, data: { status: 'PAUSED' } });
        addCampaignLog(campaign.id, `Campaign paused: ${scheduleError}`);
        await broadcastCampaignUpdates(campaign.id, campaign.userId);
        continue;
      }
      const timezone = campaign.timezone || 'UTC';
      const sentToday = await countCampaignSendsToday(campaign.id, timezone);
      let accountBudget: Awaited<ReturnType<typeof accountSendBudget>>;
      try {
        accountBudget = await accountSendBudget(campaign);
      } catch (error: any) {
        await prisma.campaign.updateMany({ where: { id: campaign.id, status: { in: ['RUNNING', 'WAITING'] } }, data: { status: 'PAUSED' } });
        addCampaignLog(campaign.id, `Campaign paused: account sending settings could not be read (${error.message}).`);
        await broadcastCampaignUpdates(campaign.id, campaign.userId);
        continue;
      }

      if (accountBudget?.archived) {
        await prisma.campaign.updateMany({ where: { id: campaign.id, status: { in: ['RUNNING', 'WAITING'] } }, data: { status: 'PAUSED' } });
        addCampaignLog(campaign.id, 'Campaign paused because its LinkedIn account is archived.');
        await broadcastCampaignUpdates(campaign.id, campaign.userId);
        continue;
      }

      // A managed campaign must not start a browser send from a stale database status.
      // Legacy unassigned campaigns keep their existing manual-login flow.
      if (campaign.accountId && accountBudget?.accountStatus !== 'CONNECTED') {
        await prisma.campaign.updateMany({ where: { id: campaign.id, status: { in: ['RUNNING', 'WAITING'] } }, data: { status: 'PAUSED' } });
        addCampaignLog(campaign.id, 'Campaign paused: confirm this LinkedIn account is signed in before resuming.');
        await broadcastCampaignUpdates(campaign.id, campaign.userId);
        continue;
      }

      if (accountBudget && accountBudget.reviewRequired > 0) {
        await prisma.campaign.updateMany({ where: { id: campaign.id, status: { in: ['RUNNING', 'WAITING'] } }, data: { status: 'PAUSED' } });
        addCampaignLog(campaign.id, 'Campaign paused because an invitation from this LinkedIn account needs review.');
        await broadcastCampaignUpdates(campaign.id, campaign.userId);
        continue;
      }

      if (campaign.status === 'WAITING') {
        if (sentToday >= campaign.dailyLimit || (accountBudget && (accountBudget.count >= accountBudget.limit || accountBudget.weeklyFull))) {
          continue; // Still the same campaign-local day.
        }
        // Guarded: a user may have paused this campaign during the slow budget queries above.
        const reopened = await prisma.campaign.updateMany({ where: { id: campaign.id, status: 'WAITING' }, data: { status: 'RUNNING' } });
        if (!reopened.count) continue;
        addCampaignLog(campaign.id, `New campaign day started in ${timezone}; daily sending window reopened automatically.`);
        await logOutreachEvent(campaign.userId, campaign.id, null, 'CAMPAIGN_RESUMED', `Daily limit reset for the new day in ${timezone}. Campaign resumed automatically.`);
        await broadcastCampaignUpdates(campaign.id, campaign.userId);
      }

      // a. Check if schedule allows sending right now
      if (!isWithinCampaignSchedule(campaign)) {
        const now = Date.now();
        const lastLog = lastScheduleLog.get(campaign.id) || 0;
        if (now - lastLog > 60 * 1000) { // 1 minute throttle
          lastScheduleLog.set(campaign.id, now);
          const tz = campaign.timezone || 'UTC';
          const formatter = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz });
          const current = formatter.format(new Date());
          emitExecutionLog(
            campaign.userId, 
            campaign.id, 
            `Idle: Outside scheduled working hours (currently ${current} ${tz}, scheduled ${campaign.workingHours} ${tz}).`
          );
        }
        continue;
      }

      // b. Check daily limit cap
      if (sentToday >= campaign.dailyLimit) {
        addCampaignLog(campaign.id, `Daily safety limit of ${campaign.dailyLimit} reached. Pausing for today.`);
        await logOutreachEvent(campaign.userId, campaign.id, null, 'DAILY_LIMIT_HIT', `Daily sending cap limit of ${campaign.dailyLimit} reached.`);
        await sendNotification(campaign.userId, campaign.id, 'DAILY_LIMIT_REACHED', `Daily sending cap of ${campaign.dailyLimit} reached for Campaign: ${campaign.name}.`);
        
        // Transition campaign to WAITING (resumes next day) — never over a concurrent Pause.
        await prisma.campaign.updateMany({
          where: { id: campaign.id, status: 'RUNNING' },
          data: { status: 'WAITING' }
        });
        await broadcastCampaignUpdates(campaign.id, campaign.userId);
        continue;
      }

      // Multiple campaigns can share an account. Their combined sends must honor that
      // account's limit, including legacy campaigns bound to the default browser.
      if (accountBudget && accountBudget.weeklyFull) {
        await prisma.campaign.updateMany({ where: { id: campaign.id, status: 'RUNNING' }, data: { status: 'WAITING' } });
        addCampaignLog(campaign.id, `Weekly safety limit reached: ${accountBudget.week}/${accountBudget.weeklyLimit} invites from this LinkedIn account in the last 7 days. Sending resumes automatically as older invites leave the window.`);
        await broadcastCampaignUpdates(campaign.id, campaign.userId);
        continue;
      }
      if (accountBudget && accountBudget.count >= accountBudget.limit) {
        await prisma.campaign.updateMany({ where: { id: campaign.id, status: 'RUNNING' }, data: { status: 'WAITING' } });
        addCampaignLog(campaign.id, `Account daily limit of ${accountBudget.limit} reached in ${accountBudget.timezone} (all invites from this account count).${accountBudget.slowedBecause ? ` ${accountBudget.slowedBecause}` : ''} Waiting for the next day.`);
        await broadcastCampaignUpdates(campaign.id, campaign.userId);
        continue;
      }

      // c. Check the outstanding-invites cap — distinct from the daily send cap: this bounds
      // how many invites can be sitting unanswered (still INVITED) at once, regardless of
      // day, rather than resetting every 24h. Configured via the wizard's "Max Pending
      // Invites" field (campaign.maxPending), which was previously collected and stored but
      // never actually enforced anywhere.
      const outstandingInvites = await prisma.campaignProspect.count({
        where: { campaignId: campaign.id, status: 'INVITED' }
      });

      if (outstandingInvites >= campaign.maxPending) {
        const now = Date.now();
        const lastLog = lastMaxPendingLog.get(campaign.id) || 0;
        if (now - lastLog > 60 * 1000) {
          lastMaxPendingLog.set(campaign.id, now);
          addCampaignLog(campaign.id, `Outstanding invites cap of ${campaign.maxPending} reached (${outstandingInvites} still awaiting a response) — holding off on new sends until some resolve.`);
        }
        continue;
      }

      // d. Find the next pending prospect. With warm-up on, only people warmed up at least
      // warmUpWaitHours ago can be invited; otherwise the next person is warmed up first.
      const warmUpReadyBefore = new Date(Date.now() - campaign.warmUpWaitHours * 60 * 60 * 1000);
      const prospect = await prisma.campaignProspect.findFirst({
        where: { campaignId: campaign.id, status: 'PENDING', ...(campaign.warmUpEnabled ? { warmedAt: { lte: warmUpReadyBefore } } : {}) },
        orderBy: { createdAt: 'asc' }
      });

      if (!prospect && campaign.warmUpEnabled) {
        const handled = await runNextWarmUp(campaign, timezone, accountBudget);
        if (handled) continue;
      }

      if (!prospect) {
        const needsReview = await prisma.campaignProspect.count({
          where: { campaignId: campaign.id, status: 'REVIEW_REQUIRED' }
        });
        if (needsReview > 0) {
          await prisma.campaign.updateMany({ where: { id: campaign.id, status: 'RUNNING' }, data: { status: 'PAUSED' } });
          addCampaignLog(campaign.id, `${needsReview} invitation outcome(s) require review before this campaign can finish.`);
          await broadcastCampaignUpdates(campaign.id, campaign.userId);
          continue;
        }
        // Campaign completed!
        const finished = await prisma.campaign.updateMany({
          where: { id: campaign.id, status: 'RUNNING' },
          data: { status: 'COMPLETED' }
        });
        if (!finished.count) continue;
        addCampaignLog(campaign.id, `Campaign outreach finished successfully.`);
        await logOutreachEvent(campaign.userId, campaign.id, null, 'CAMPAIGN_FINISHED', 'Campaign outreach completed successfully.');
        await sendNotification(campaign.userId, campaign.id, 'CAMPAIGN_COMPLETED', `Campaign "${campaign.name}" completed successfully.`);
        await broadcastCampaignUpdates(campaign.id, campaign.userId);
        continue;
      }

      // e. Reserve prospect and mark as PROCESSING
      if (!reserveProspect(prospect.id)) {
        continue; // Already processed by another thread
      }

      let markedProcessing = false;
      try {
        // f. Execute LinkedIn Connection request — locked per account so this never overlaps
        // with an autopilot sweep (inbox replies, invite accepts, comment replies, auto-post,
        // prospecting) touching the same account's browser at the same time. The lock is
        // acquired BEFORE the row becomes PROCESSING: if the account stays busy, the lock
        // wait times out with LockBusyError and the row is still PENDING — no browser action
        // happened, so there is nothing to review and nothing to pause.
        const executionResult = await withAccountLock(campaign.accountId || campaign.userId, async () => {
          const claimed = await prisma.campaignProspect.updateMany({
            where: { id: prospect.id, status: 'PENDING' },
            data: { status: 'PROCESSING' }
          });
          if (!claimed.count) return null;
          markedProcessing = true;
          broadcastToUser(campaign.userId, 'prospect.updated', {
            campaignId: campaign.id,
            prospect: { ...prospect, status: 'PROCESSING' }
          });
          await broadcastCampaignUpdates(campaign.id, campaign.userId);
          return executeLinkedinConnection(prospect.id);
        });
        if (!executionResult) continue; // Another worker or an operator changed this row first.

        // g. Update prospect details based on connection outcome
        const statusMapping: Record<string, string> = {
          'SENT': 'INVITED',
          'CONNECTED': 'ACCEPTED',
          'PENDING': 'INVITED',
          'FAILED': 'FAILED',
          'BLOCKED': 'BLOCKED',
          'SKIPPED': 'SKIPPED'
        };

        const finalStatus = executionResult.errorCode === 'SEND_UNCONFIRMED'
          ? 'REVIEW_REQUIRED'
          : statusMapping[executionResult.status] || 'FAILED';
        
        let errorMsg = executionResult.errorMessage || null;
        if (executionResult.errorCode) {
          errorMsg = `[${executionResult.errorCode}] ${executionResult.errorMessage || 'Execution failure.'}`;
        }

        // An invitation that was ALREADY pending when the profile opened was not sent by this
        // attempt (typically another campaign on the same account sent it). Record it as
        // INVITED for acceptance tracking, but without sentAt so it does not consume today's
        // campaign/account budget or count as a send in reports.
        const alreadyPending = finalStatus === 'INVITED' && executionResult.status === 'PENDING';
        const alreadyConnected = finalStatus === 'ACCEPTED' && executionResult.status === 'CONNECTED';
        const attemptAt = new Date();
        const finalProspect = await prisma.campaignProspect.update({
          where: { id: prospect.id },
          data: {
            status: finalStatus,
            personalizedMessage: executionResult.message || null,
            errorMessage: errorMsg,
            reason: executionResult.errorCode || (alreadyPending ? 'ALREADY_PENDING' : alreadyConnected ? 'ALREADY_CONNECTED' : null),
            lastAttempt: attemptAt,
            sentAt: executionResult.status === 'SENT' ? attemptAt : null,
            ...(alreadyConnected ? { acceptedAt: attemptAt } : {})
          }
        });

        // Broadcast updates
        broadcastToUser(campaign.userId, 'prospect.updated', {
          campaignId: campaign.id,
          prospect: finalProspect
        });

        // h. Handle execution error codes to transition Campaign state machine.
        // SESSION_LOGGED_OUT must pause the campaign exactly like the restriction codes do —
        // without it, every remaining PENDING prospect gets picked up on the next 10s tick and
        // fails the same way (session is still dead), burning through the whole list one row
        // at a time instead of stopping at the first failure and asking the user to log back in.
        const isSessionLoggedOut = executionResult.errorCode === 'SESSION_LOGGED_OUT' || executionResult.sessionExpired === true;
        const needsReview = finalStatus === 'REVIEW_REQUIRED';
        const isRestriction = executionResult.errorCode === 'CAPTCHA_TRIGGERED' || executionResult.errorCode === 'TEMP_RESTRICTION' || executionResult.errorCode === 'WEEKLY_LIMIT_REACHED';
        const recentFailures = ['FAILED', 'SKIPPED'].includes(finalStatus)
          ? await prisma.campaignProspect.findMany({
              where: { campaignId: campaign.id, lastAttempt: { not: null } },
              orderBy: [{ lastAttempt: 'desc' }, { id: 'desc' }],
              take: 3,
              select: { status: true, reason: true }
            })
          : [];
        const repeatedFailures = hasRepeatedOutreachFailures(recentFailures);
        const browserUnavailable = isImmediateInfrastructureFailure(executionResult.errorCode);
        const proxyUnavailable = executionResult.errorCode === 'PROXY_FAILURE' || isProxyFailure(executionResult.errorMessage);
        if (isRestriction || isSessionLoggedOut || needsReview || browserUnavailable || proxyUnavailable || repeatedFailures) {
          // Other campaigns can share the same browser, including legacy campaigns
          // assigned to this user's default account. Stop all of them immediately.
          const affectedCampaignIds = accountBudget
            ? await pauseCampaignsForAccount(accountBudget.accountId, campaign.userId, isSessionLoggedOut)
            : [];
          if (!accountBudget) {
            await prisma.campaign.updateMany({
              where: { id: campaign.id, status: { in: ['RUNNING', 'WAITING'] } },
              data: { status: 'PAUSED' }
            });
          }
          for (const affectedId of affectedCampaignIds) {
            if (affectedId !== campaign.id) {
              addCampaignLog(affectedId, `Campaign paused because another campaign on this LinkedIn account reported ${executionResult.errorCode || 'an unconfirmed invitation'}.`);
              await broadcastCampaignUpdates(affectedId, campaign.userId);
            }
          }

          await logOutreachEvent(
            campaign.userId,
            campaign.id,
            prospect.id,
            'CAMPAIGN_PAUSED',
            needsReview && isSessionLoggedOut
              ? 'Execution paused — the invitation outcome needs review and LinkedIn signed this account out.'
              : needsReview
              ? 'Execution paused — invitation may have been sent, but LinkedIn did not confirm the result.'
              : isSessionLoggedOut
              ? `Execution paused — LinkedIn session logged out.`
              : browserUnavailable
              ? 'Execution paused — the account browser could not be started. Check the worker and browser before resuming.'
              : proxyUnavailable
              ? 'Execution paused — the proxy connection or authentication failed. Check proxy credentials and connectivity before resuming.'
              : repeatedFailures
              ? 'Execution paused after three consecutive browser or network failures; inspect the live account before resuming.'
              : `Execution paused due to restriction: ${executionResult.errorCode}`
          );

          await sendNotification(
            campaign.userId,
            campaign.id,
            needsReview ? 'CAMPAIGN_REVIEW_REQUIRED' : 'CAMPAIGN_FAILED',
            needsReview && isSessionLoggedOut
              ? `Campaign paused: check the invitation for ${prospect.firstName || 'this prospect'} on LinkedIn, then sign in again and confirm the account before resuming.`
              : needsReview
              ? `Campaign paused: check the invitation outcome for ${prospect.firstName || 'this prospect'} on LinkedIn before retrying.`
              : isSessionLoggedOut
              ? `Campaign paused automatically — your LinkedIn session logged out. Please log back in via the browser, then resume the campaign.`
              : browserUnavailable
              ? 'Campaign paused because the account browser could not be started. Check the worker container and browser session before resuming.'
              : proxyUnavailable
              ? 'Campaign paused after a proxy connection or authentication failure. Verify the proxy server and credentials, then confirm LinkedIn sign-in before resuming.'
              : repeatedFailures
              ? 'Campaign paused after three consecutive browser or network failures. Inspect the live browser and the failed profiles before resuming.'
              : `Campaign paused automatically because a ${executionResult.errorCode} restriction was encountered.`
          );
        }

        await broadcastCampaignUpdates(campaign.id, campaign.userId);

        // i. Safe throttling delay (sleep randomly to bypass bot triggers)
        const baseDelay = campaign.randomDelay || 60;
        const actualDelay = baseDelay * (0.8 + Math.random() * 0.4); // Randomizes delay by +/- 20%
        
        emitExecutionLog(
          campaign.userId,
          campaign.id,
          `Throttling: Sleeping for ${Math.round(actualDelay)}s to simulate human behavior.`
        );

        await pacingSleep(actualDelay * 1000);

      } catch (err: any) {
        if (!markedProcessing) {
          // The lock was never obtained (LockBusyError) or the claim itself failed: no
          // browser action happened and the row is still PENDING, so it is retried on a later
          // tick. Not a send failure — it neither pauses campaigns nor counts toward the
          // three-consecutive-failures rule.
          addCampaignLog(campaign.id, err instanceof LockBusyError
            ? 'LinkedIn account is busy with another automation task; this prospect will be retried shortly.'
            : `Could not start this prospect (${err.message || 'unknown error'}); it stays queued.`);
          continue;
        }
        // executeLinkedinConnection (executor.ts) is designed to always resolve to a structured
        // ExecutionResult rather than throw, but a few calls inside it aren't wrapped in their
        // own try/catch (e.g. its initial campaignProspect.findUnique read) — a transient failure
        // there (a SQLite "database is locked" error is the realistic trigger, given how many
        // ticks/sweeps write to this DB concurrently) surfaces as a genuine rejection instead.
        // Without this catch, the prospect stayed stuck at status 'PROCESSING' forever — nothing
        // resets that except recoverInterruptedJobs() at the NEXT process boot — and the throw
        // also escaped all the way to processActiveCampaigns' own outer catch, silently skipping
        // every other RUNNING campaign plus this tick's verification/follow-up passes entirely.
        console.error(`[Campaign Scheduler] Unexpected error executing connection for prospect ${prospect.id}:`, err.message || err);
        // Guarded on PROCESSING so an error raised after the real outcome was recorded (e.g.
        // a notification write) cannot overwrite that outcome.
        const held = await prisma.campaignProspect.updateMany({
          where: { id: prospect.id, status: 'PROCESSING' },
          data: {
            status: 'REVIEW_REQUIRED',
            reason: err instanceof LockLeaseLostError ? 'LOCK_LEASE_LOST' : 'EXECUTION_INTERRUPTED',
            errorMessage: `Execution stopped unexpectedly: ${err.message || 'Unknown error'}. Check LinkedIn before retrying.`,
            lastAttempt: new Date()
          }
        }).catch((updateErr: any) => {
          console.error(`[Campaign Scheduler] Failed to reset stuck prospect ${prospect.id} after execution error:`, updateErr.message || updateErr);
          return null;
        });
        // The outcome was already recorded before the error; the normal path handled pausing.
        if (held && held.count === 0) continue;
        // An unconfirmed outcome pauses every campaign sharing the browser, as documented.
        if (accountBudget) {
          await pauseCampaignsForAccount(accountBudget.accountId, campaign.userId, false).catch(() => []);
        }
        await prisma.campaign.updateMany({ where: { id: campaign.id, status: { in: ['RUNNING', 'WAITING'] } }, data: { status: 'PAUSED' } });
        await broadcastCampaignUpdates(campaign.id, campaign.userId);
      } finally {
        releaseProspect(prospect.id);
      }
    }

    if (stopRequested) return;

    // 2. Verify real acceptance status for previously-invited prospects (never simulated/randomized)
    await verifyInvitedProspects();

    // 2b. Same verification, applied to manually-sent (non-campaign) connection requests —
    // this tick already runs every 10s regardless of campaign activity, so no new interval
    // is needed to keep "Accepted Requests" populated for real.
    await verifySentConnectionRequests().catch((err: any) => {
      console.error('[Campaign Scheduler] verifySentConnectionRequests failed:', err.message || err);
    });

    // 2c. Same verification again, applied to notification-discovered Prospect rows — same
    // reasoning as 2b, this tick is already running regardless.
    await verifyProspectConnections().catch((err: any) => {
      console.error('[Campaign Scheduler] verifyProspectConnections failed:', err.message || err);
    });

    // 3. Send due follow-up messages to prospects who genuinely accepted
    await processFollowUps();

    // Account-level inbox automation shares the same worker and lock discipline as campaign
    // sends. It is independent of campaign status and never launches a browser by itself.
    await processAccountChatAutomations();

    // 3b. Same for notification-discovered Prospect rows. Dynamic import — prospecting.ts
    // pulls in queueManager.ts (for reserveProspect/releaseProspect), which itself imports
    // from this file, so a static top-level import here would be circular at module-load
    // time. Same avoidance already used for prospecting.ts's other cross-module call site
    // (autopilot.ts's executeAutopilotSweepLocal).
    try {
      const { processProspectFollowUps } = await import('./prospecting');
      await processProspectFollowUps();
    } catch (err: any) {
      console.error('[Campaign Scheduler] processProspectFollowUps failed:', err.message || err);
    }

  } catch (error) {
    console.error('[Campaign Processor Error]:', error);
  } finally {
    isProcessing = false;
  }
}

// LinkedIn typically auto-expires an unaccepted invitation after ~3 weeks.
const INVITE_EXPIRY_DAYS = 21;
// How often we're willing to re-check a given prospect's relationship status.
const VERIFY_COOLDOWN_HOURS = 24;
// Cap how many profiles we revisit per tick so verification doesn't compete with sending.
const MAX_VERIFICATIONS_PER_TICK = 5;

/**
 * Revisits a bounded batch of INVITED prospects and checks their REAL relationship status
 * on LinkedIn (via analyzeProfileState) to detect genuine acceptances. Never guesses or
 * randomizes outcomes — a prospect only becomes ACCEPTED when their profile actually shows
 * a 1st-degree connection.
 */
async function verifyInvitedProspects() {
  try {
    const cooldownCutoff = new Date(Date.now() - VERIFY_COOLDOWN_HOURS * 60 * 60 * 1000);
    const dueForCheck = await prisma.campaignProspect.findMany({
      where: {
        status: 'INVITED',
        campaign: {
          status: { in: ['RUNNING', 'WAITING', 'COMPLETED'] },
          user: { disabledAt: null },
          OR: [
            { accountId: null, user: { linkedInAccounts: { none: { companyWorkspaceActive: true } } } },
            { linkedInAccount: { is: { companyWorkspaceActive: false, status: 'CONNECTED' } } }
          ]
        },
        OR: [
          { lastVerifiedAt: null },
          { lastVerifiedAt: { lte: cooldownCutoff } }
        ]
      },
      include: { campaign: { include: { linkedInAccount: { select: { companyWorkspaceActive: true, status: true } } } } },
      orderBy: { lastVerifiedAt: 'asc' },
      take: MAX_VERIFICATIONS_PER_TICK
    });

    for (const p of dueForCheck) {
      // Sending may be finished long before someone accepts. Keep checking invitations
      // from completed campaigns so acceptance and configured follow-ups still work.
      if (!['RUNNING', 'WAITING', 'COMPLETED'].includes(p.campaign.status)) continue;
      if (p.campaign.linkedInAccount?.companyWorkspaceActive) continue;
      if (p.campaign.accountId && p.campaign.linkedInAccount?.status !== 'CONNECTED') continue;

      if (stopRequested) break;
      let result: Awaited<ReturnType<typeof verifyProspectRelationship>>;
      try {
        result = await withAccountLock(p.campaign.accountId || p.campaign.userId, () => verifyProspectRelationship(p.id));
      } catch (lockErr) {
        // A busy account is not a verification result; try the remaining prospects and come
        // back to this one on a later tick.
        if (lockErr instanceof LockBusyError) continue;
        throw lockErr;
      }
      if (!result) {
        // Couldn't load the profile this time (network/browser issue) — leave status untouched, try again next cooldown window.
        await prisma.campaignProspect.update({ where: { id: p.id }, data: { lastVerifiedAt: new Date() } });
        continue;
      }

      if (result.relationship === '1st') {
        const updated = await prisma.campaignProspect.update({
          where: { id: p.id },
          data: { status: 'ACCEPTED', acceptedAt: new Date(), lastVerifiedAt: new Date() }
        });
        const logMsg = `${p.firstName || ''} ${p.lastName || ''} accepted your LinkedIn connection request!`;
        addCampaignLog(p.campaignId, logMsg);
        broadcastToUser(p.campaign.userId, 'prospect.updated', { campaignId: p.campaignId, prospect: updated });
        await logOutreachEvent(p.campaign.userId, p.campaignId, p.id, 'INVITE_ACCEPTED', logMsg);
        await broadcastCampaignUpdates(p.campaignId, p.campaign.userId);
        continue;
      }

      const sentAt = p.sentAt || p.createdAt;
      const expiryCutoff = new Date(Date.now() - INVITE_EXPIRY_DAYS * 24 * 60 * 60 * 1000);
      if (sentAt < expiryCutoff) {
        const updated = await prisma.campaignProspect.update({
          where: { id: p.id },
          data: { status: 'IGNORED', lastVerifiedAt: new Date() }
        });
        const logMsg = `Invitation to ${p.firstName || ''} ${p.lastName || ''} expired without a response after ${INVITE_EXPIRY_DAYS} days.`;
        addCampaignLog(p.campaignId, logMsg);
        broadcastToUser(p.campaign.userId, 'prospect.updated', { campaignId: p.campaignId, prospect: updated });
        await logOutreachEvent(p.campaign.userId, p.campaignId, p.id, 'INVITE_EXPIRED', logMsg);
        await broadcastCampaignUpdates(p.campaignId, p.campaign.userId);
        continue;
      }

      // Still genuinely pending — just record that we checked, no status change.
      await prisma.campaignProspect.update({ where: { id: p.id }, data: { lastVerifiedAt: new Date() } });
    }
  } catch (e) {
    console.error('[Campaign Verification] Failed to verify invited prospects:', e);
  }
}

// Cap follow-up sends per tick — shares the account's browser/messaging surface with everything else.
const MAX_FOLLOWUPS_PER_TICK = 5;
// A failed follow-up is retried with exponential backoff and abandoned after this many
// attempts, so a few broken threads cannot occupy every per-tick slot indefinitely.
export const FOLLOWUP_MAX_ATTEMPTS = 5;
const FOLLOWUP_BACKOFF_BASE_MS = 30 * 60_000;
const FOLLOWUP_BACKOFF_MAX_MS = 24 * 60 * 60_000;

export function followUpBackoffMs(attempts: number): number {
  return Math.min(FOLLOWUP_BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), FOLLOWUP_BACKOFF_MAX_MS);
}

/**
 * Sends follow-up messages to prospects who genuinely accepted (per verifyInvitedProspects),
 * once the campaign's configured delay has elapsed since real acceptance. Follow-ups obey the
 * same working window and Company-mode exclusions as invitations.
 */
export async function processFollowUps() {
  try {
    const dueCampaigns = await prisma.campaign.findMany({
      where: {
        followUpEnabled: true,
        status: { in: ['RUNNING', 'WAITING', 'COMPLETED'] },
        user: { disabledAt: null },
        OR: [
          { accountId: null, user: { linkedInAccounts: { none: { companyWorkspaceActive: true } } } },
          { linkedInAccount: { is: { companyWorkspaceActive: false } } }
        ]
      },
      include: { linkedInAccount: { select: { companyWorkspaceActive: true, status: true } } }
    });

    let sentThisTick = 0;
    for (const campaign of dueCampaigns) {
      if (sentThisTick >= MAX_FOLLOWUPS_PER_TICK || stopRequested) break;
      if (campaign.linkedInAccount?.companyWorkspaceActive) continue;
      if (campaign.accountId && campaign.linkedInAccount?.status !== 'CONNECTED') continue;
      if (!isWithinCampaignSchedule(campaign)) continue;

      const now = new Date();
      const delayCutoff = new Date(now.getTime() - campaign.followUpDelayDays * 24 * 60 * 60 * 1000);
      const due = await prisma.campaignProspect.findMany({
        where: {
          campaignId: campaign.id,
          status: 'ACCEPTED',
          followUpSentAt: null,
          repliedAt: null,
          acceptedAt: { lte: delayCutoff },
          followUpAttempts: { lt: FOLLOWUP_MAX_ATTEMPTS },
          AND: [
            { OR: [{ followUpNextAt: null }, { followUpNextAt: { lte: now } }] },
            // People who were already 1st-degree before the campaign never accepted an
            // invitation from it; a "thanks for connecting" follow-up does not apply.
            { OR: [{ reason: null }, { reason: { not: 'ALREADY_CONNECTED' } }] }
          ]
        },
        orderBy: { acceptedAt: 'asc' },
        take: MAX_FOLLOWUPS_PER_TICK - sentThisTick
      });
      if (!due.length) continue;
      const scope = await accountCampaignScope(campaign);

      for (const prospect of due) {
        if (stopRequested) break;
        // Reuses the same in-memory lock the connect flow uses — guards against this exact
        // prospect being picked up twice within this process (e.g. overlapping ticks).
        if (!reserveProspect(prospect.id)) {
          continue;
        }

        let attempted = false;
        let accountBusy = false;
        try {
          // The same person can appear in two campaigns on one account. Only one of them may
          // send the follow-up message.
          const sibling = await prisma.campaignProspect.findFirst({
            where: {
              id: { not: prospect.id },
              followUpSentAt: { not: null },
              linkedinUrl: { equals: prospect.linkedinUrl, mode: 'insensitive' },
              campaign: scope
            },
            select: { id: true }
          });
          if (sibling) {
            await prisma.campaignProspect.update({
              where: { id: prospect.id },
              data: { followUpAttempts: FOLLOWUP_MAX_ATTEMPTS, followUpNextAt: null, followUpError: 'DUPLICATE_FOLLOWUP_SKIPPED: another campaign on this LinkedIn account already sent this person a follow-up.' }
            });
            addCampaignLog(campaign.id, `Follow-up skipped for ${prospect.firstName || ''} ${prospect.lastName || ''}: another campaign on this account already messaged them.`);
            continue;
          }

          // Claim BEFORE actually sending, not after: if the process crashes mid-send, this
          // field staying set (rather than null) is what stops the next tick from sending an
          // identical follow-up again — the connect flow gets the same guarantee from its
          // PROCESSING status transition. A genuine (non-crash) failure explicitly reverts
          // this back to null below so it's retried after a backoff.
          const claimed = await prisma.campaignProspect.updateMany({
            where: { id: prospect.id, followUpSentAt: null },
            data: { followUpSentAt: new Date() }
          });
          if (!claimed.count) continue;
          attempted = true;
          sentThisTick++;

          let result: { status: string; message?: string; errorMessage?: string; unconfirmed?: boolean };
          let reviewRequired = false;
          try {
            result = await withAccountLock(campaign.accountId || campaign.userId, () => executeFollowUpMessage(prospect.id));
          } catch (sendErr: any) {
            if (sendErr instanceof LockBusyError) {
              // Nothing was sent. Release the claim without counting an attempt.
              accountBusy = true;
              attempted = false;
              sentThisTick--;
              await prisma.campaignProspect.update({ where: { id: prospect.id }, data: { followUpSentAt: null } });
              break;
            }
            if (sendErr instanceof LockLeaseLostError) {
              // The send function ran to completion; its own result is authoritative when it
              // reports SENT. Anything else is ambiguous and is never retried automatically.
              const inner = sendErr.result as { status?: string } | undefined;
              if (inner?.status === 'SENT') {
                result = inner as { status: string };
              } else {
                reviewRequired = true;
                result = { status: 'FAILED', errorMessage: sendErr.message };
              }
            } else {
              // executeFollowUpMessage resolves to {status:'FAILED'} for send failures, but a
              // failure before that (e.g. its initial DB read) still throws.
              result = { status: 'FAILED', errorMessage: sendErr.message || 'Unknown follow-up error' };
            }
          }

          if (result.status === 'REPLIED') {
            // They already wrote to us: no follow-up, now or later. The claim is released and
            // repliedAt keeps every later tick from picking them up again.
            sentThisTick--;
            const updated = await prisma.campaignProspect.update({
              where: { id: prospect.id },
              data: { followUpSentAt: null, followUpNextAt: null, followUpError: null, repliedAt: new Date() }
            });
            addCampaignLog(campaign.id, `${prospect.firstName || ''} ${prospect.lastName || ''} already replied, so no follow-up was sent. Continue the conversation in the Inbox.`);
            broadcastToUser(campaign.userId, 'prospect.updated', { campaignId: campaign.id, prospect: updated });
          } else if (result.status === 'SENT') {
            const updated = await prisma.campaignProspect.update({
              where: { id: prospect.id },
              data: { followUpMessage: result.message || null, followUpError: null, followUpNextAt: null }
            });
            const logMsg = `Follow-up sent to ${prospect.firstName || ''} ${prospect.lastName || ''}.`;
            addCampaignLog(campaign.id, logMsg);
            broadcastToUser(campaign.userId, 'prospect.updated', { campaignId: campaign.id, prospect: updated });
          } else if (reviewRequired || result.unconfirmed) {
            // Send was clicked (or the lock lapsed mid-send) but delivery was not confirmed:
            // a second message is worse than a missed one, so never resend automatically.
            // Keep followUpSentAt set so no tick resends; the operator checks the thread.
            await prisma.campaignProspect.update({
              where: { id: prospect.id },
              data: { followUpError: result.unconfirmed && !reviewRequired
                ? 'FOLLOWUP_REVIEW_REQUIRED: Send was clicked but the message was not confirmed in the conversation. Check it before sending again.'
                : 'FOLLOWUP_REVIEW_REQUIRED: the browser lock lapsed while sending. Check the LinkedIn conversation before sending again.' }
            });
            addCampaignLog(campaign.id, `Follow-up outcome for ${prospect.firstName || ''} ${prospect.lastName || ''} needs review; it will not be resent automatically.`);
          } else {
            const attempts = prospect.followUpAttempts + 1;
            const exhausted = attempts >= FOLLOWUP_MAX_ATTEMPTS;
            const reason = result.errorMessage || 'Unknown follow-up error';
            await prisma.campaignProspect.update({
              where: { id: prospect.id },
              data: {
                followUpSentAt: null,
                followUpAttempts: attempts,
                followUpNextAt: exhausted ? null : new Date(Date.now() + followUpBackoffMs(attempts)),
                followUpError: exhausted ? `FOLLOWUP_FAILED: gave up after ${attempts} attempts. Last error: ${reason}` : reason
              }
            });
            addCampaignLog(campaign.id, exhausted
              ? `Follow-up abandoned for ${prospect.firstName || ''} ${prospect.lastName || ''} after ${attempts} failed attempts: ${reason}`
              : `Follow-up failed for ${prospect.firstName || ''} ${prospect.lastName || ''} (attempt ${attempts}/${FOLLOWUP_MAX_ATTEMPTS}): ${reason}`);
          }
        } finally {
          releaseProspect(prospect.id);
        }

        if (accountBusy || !attempted) continue;
        // Same human-pacing delay as the connect flow, applied between follow-up sends too.
        const baseDelay = campaign.randomDelay || 60;
        const actualDelay = baseDelay * (0.8 + Math.random() * 0.4);
        await pacingSleep(actualDelay * 1000);
      }
    }
  } catch (e) {
    console.error('[Campaign Follow-Up] Failed to process follow-ups:', e);
  }
}

/**
 * Starts the background processing loop
 */
export async function startCampaignRunner() {
  if (runnerInterval) {
    clearInterval(runnerInterval);
  }

  // Recover interrupted PROCESSING jobs at server boot
  await recoverInterruptedJobs();
  
  // Tick every 10 seconds to check active campaigns
  runnerInterval = setInterval(() => {
    processActiveCampaigns();
  }, 10000);
  
  console.log('[Campaign Scheduler] Background Campaign Runner started (10s check interval).');
}

/**
 * Stops the background processing loop
 */
export function stopCampaignRunner() {
  if (runnerInterval) {
    clearInterval(runnerInterval);
    runnerInterval = null;
    console.log('[Campaign Scheduler] Background Campaign Runner stopped.');
  }
}
