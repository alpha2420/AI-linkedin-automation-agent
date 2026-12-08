import { Worker, Job as BullJob } from 'bullmq';
import prisma from '../db';
import * as automationService from '../services/automation';
import { executeAutopilotSweepLocal } from '../services/autopilot';
import { cleanStaleSidecars } from '../services/displayPool';
import { AUTOMATION_USE_XVFB } from '../services/automationConfig';
import { executeProspectConnection } from '../services/linkedin/prospectExecutor';
import { startCampaignRunner, requestCampaignRunnerStop, waitForCampaignRunnerIdle } from '../services/campaignRunner';
import { withAccountLock } from '../services/accountLock';
import { syncPostComments } from '../services/commentSync';
import { syncPostStats } from '../services/postStats';
import { persistWithRetry } from '../services/persistOutcome';
import { companyWorkspaceBlocker, normalizeCompanyPageUrl } from '../services/companyWorkspace';
import { isApprovedAccountPost } from '../services/accountPublishing';
import { QUEUE_NAME, createRedisConnection } from './connection';
import { importLinkedinCookies } from '../services/linkedinCookieImport';
import { deleteAccountProfile } from '../services/accountProxy';
import { runLinkedInHealthCheck } from '../services/linkedin/healthCheck';

// Autopilot helper: delegates to the full sweep implementation (browser check, N8N
// engine branch, daily-cap auto-stop, auto-posting) rather than a partial duplicate of it.
async function runSweep(userId: string) {
  console.log(`[Queue Worker] Running sweep for user: ${userId}`);
  await executeAutopilotSweepLocal(userId);
}

// Several older queue jobs are user-scoped rather than account-scoped. Since they resolve the
// user's default browser, they must wait while any of that user's accounts is in manual Company
// mode; otherwise a legacy job could unexpectedly drive the Page-admin browser.
async function assertNoUserCompanyWorkspace(userId: string) {
  const active = await prisma.linkedInAccount.findFirst({
    where: { userId, companyWorkspaceActive: true },
    select: { name: true }
  });
  if (active) throw new Error(`Company Page workspace is active for ${active.name}. End company mode before running automation.`);
}

// A queued draft is APPROVED. Exactly one sender (this worker, or the LOCAL autopilot sweep)
// may move it to PROCESSING; whoever loses the claim must not send.
type DraftModel = 'suggestedReply' | 'connectionRequest' | 'commentSuggestion';
export async function claimApprovedDraft(model: DraftModel, id: string): Promise<boolean> {
  const where = { id, status: 'APPROVED' };
  const data = { status: 'PROCESSING' };
  const result = model === 'suggestedReply' ? await prisma.suggestedReply.updateMany({ where, data })
    : model === 'connectionRequest' ? await prisma.connectionRequest.updateMany({ where, data })
    : await prisma.commentSuggestion.updateMany({ where, data });
  return result.count === 1;
}

// Dispatch + status-transition logic — unchanged from the pre-BullMQ polling worker except for
// how it's invoked (BullMQ's processor callback below, instead of a `while(true)` poll loop
// fetching the oldest PENDING row every 2s). The Prisma `Job` row is still the source of truth
// for status/result/error; `bullJobData` only carries a pointer to it.
async function processJob(jobId: string): Promise<void> {
  const job = await prisma.job.findUnique({ where: { id: jobId } });
  if (!job) {
    console.error(`[Queue Worker] Job ${jobId} not found in the database — nothing to process.`);
    return;
  }
  if (job.status !== 'PENDING') {
    // Defensive only: BullMQ's own attempts:1 + removeOnComplete/removeOnFail mean a job should
    // never be delivered twice, but if it ever were, re-running a non-idempotent send is exactly
    // the bug this whole codebase has been hardened against — refuse rather than risk it.
    console.error(`[Queue Worker] Job ${jobId} is not PENDING (status: ${job.status}) — refusing to process it again.`);
    return;
  }

  // Update status to PROCESSING — atomically, so a duplicate delivery cannot also proceed.
  const claimed = await prisma.job.updateMany({
    where: { id: job.id, status: 'PENDING' },
    data: { status: 'PROCESSING', updatedAt: new Date() }
  });
  if (claimed.count !== 1) {
    console.error(`[Queue Worker] Job ${jobId} was claimed elsewhere — refusing to process it again.`);
    return;
  }

  console.log(`[Queue Worker] Processing job ID: ${job.id} | Type: ${job.type}`);

  try {
    const payload = JSON.parse(job.payload);
    const ownerId = job.userId || payload?.userId;
    if (ownerId && job.type !== 'CLOSE_BROWSER') {
      const owner = await prisma.user.findUnique({ where: { id: ownerId }, select: { disabledAt: true } });
      if (!owner || owner.disabledAt) throw new Error('User account is inactive; queued action was not run.');
    }
    let jobResult: any = undefined;

    switch (job.type) {
      case 'SWEEP':
        await runSweep(payload.userId);
        break;

      case 'REPLY_ACTIVE_CHAT': {
        await assertNoUserCompanyWorkspace(payload.userId);
        jobResult = await withAccountLock(payload.userId, () => automationService.replyActiveChat(payload.userId, !!payload.force));
        break;
      }

      case 'REPLY_ALL_UNREAD': {
        await assertNoUserCompanyWorkspace(payload.userId);
        jobResult = await withAccountLock(payload.userId, () => automationService.replyAllUnreadChats(payload.userId));
        break;
      }

      case 'LINKEDIN_HEALTH_CHECK': {
        // Read-only: opens LinkedIn pages and reports which elements are found. Sends nothing.
        jobResult = await withAccountLock(payload.userId, () => runLinkedInHealthCheck(payload.userId, { profileUrl: payload.profileUrl || null }));
        break;
      }

      // Views / reactions / comments / reposts of recent posts (read-only).
      case 'SYNC_POST_STATS': {
        await assertNoUserCompanyWorkspace(payload.userId);
        jobResult = await withAccountLock(payload.userId, () => syncPostStats(payload.userId));
        break;
      }

      // Read comments on the user's recent posts into the Inbox (drafts only; nothing posted).
      case 'SYNC_COMMENTS': {
        await assertNoUserCompanyWorkspace(payload.userId);
        jobResult = await withAccountLock(payload.userId, () => syncPostComments(payload.userId));
        break;
      }

      // Every case below now shares this process with the campaign runner (and, via the SWEEP
      // case above, the autopilot sweep) — all locked per account so none of them can drive
      // the same account's browser at the same moment. See accountLock.ts.
      case 'SEND_REPLY': {
        const reply = await prisma.suggestedReply.findUnique({ where: { id: payload.draftId } });
        if (!reply) {
          throw new Error(`SuggestedReply draft ${payload.draftId} not found — cannot determine which account to send from.`);
        }
        await assertNoUserCompanyWorkspace(reply.userId);
        await withAccountLock(reply.userId, async () => {
          if (!await claimApprovedDraft('suggestedReply', payload.draftId)) {
            jobResult = { skipped: true, reason: 'Draft was already sent or is being sent elsewhere.' };
            return;
          }
          const sent = await automationService.sendSuggestedReply(payload.draftId, payload.replyText);
          if (sent?.cancelled) jobResult = { skipped: true, reason: 'They wrote in the conversation after this re-engagement draft was made, so it was cancelled and nothing was sent.' };
        });
        break;
      }

      // Engagement autopilot (Settings → Autopilot → Run now). Never launches the browser.
      case 'ENGAGE_FEED':
      case 'ENGAGE_REENGAGE': {
        await assertNoUserCompanyWorkspace(payload.userId);
        const { runFeedNow, runReengageNow } = await import('../services/engagement/runtime');
        jobResult = await withAccountLock<any>(payload.userId, () => job.type === 'ENGAGE_FEED'
          ? runFeedNow(payload.userId, { manual: true })
          : runReengageNow(payload.userId, { manual: true }));
        if (jobResult && !jobResult.ran && jobResult.reason) throw new Error(jobResult.reason);
        break;
      }

      // An approved top-level comment on someone else's post. Counts against the daily comment
      // limit: when today's limit is used up it stays APPROVED and the next feed run posts it.
      case 'SEND_OUTBOUND_COMMENT': {
        const comment = await prisma.commentSuggestion.findUnique({ where: { id: payload.draftId } });
        if (!comment) throw new Error(`CommentSuggestion ${payload.draftId} not found.`);
        await assertNoUserCompanyWorkspace(comment.userId);
        const { outboundCommentAllowed, sendOutboundComment } = await import('../services/engagement/runtime');
        await withAccountLock(comment.userId, async () => {
          if (!await outboundCommentAllowed(comment.userId)) {
            jobResult = { deferred: true, reason: "Today's comment limit is reached. The comment stays approved and is posted on the next run tomorrow." };
            return;
          }
          if (!await claimApprovedDraft('commentSuggestion', payload.draftId)) {
            jobResult = { skipped: true, reason: 'Comment was already posted or is being posted elsewhere.' };
            return;
          }
          const result = await sendOutboundComment(payload.draftId, payload.replyText);
          if (!result.posted) throw new Error(result.outcome === 'ALREADY_COMMENTED' ? 'You had already commented on this post — nothing was posted.' : 'Comment may not have posted — check the post before trying again.');
        });
        break;
      }

      case 'SEND_CONNECT': {
        const draft = await prisma.connectionRequest.findUnique({
          where: { id: payload.draftId }
        });
        if (!draft) {
          throw new Error(`ConnectionRequest draft ${payload.draftId} not found — cannot determine which account to send from.`);
        }
        await assertNoUserCompanyWorkspace(draft.userId);
        const sendResult = await withAccountLock(draft.userId, async () => {
          if (!await claimApprovedDraft('connectionRequest', payload.draftId)) return null;
          return automationService.sendInvite(draft.userId, payload.name, payload.message, draft.linkedinUrl);
        });
        if (sendResult === null) {
          jobResult = { skipped: true, reason: 'Invite was already sent or is being sent elsewhere.' };
          break;
        }
        // The invite above already went out on LinkedIn — recording SENT here is bookkeeping
        // only. Retried to ride out transient DB contention, and deliberately NOT rethrown even
        // on exhaustion: letting it propagate would hit the outer catch below, which marks this
        // draft FAILED — and FAILED isn't blocked by routes/automation.ts's resend guard,
        // risking an automatic duplicate invite on retry despite the real send having already
        // succeeded.
        if (sendResult.outcome === 'SEND_UNCONFIRMED') {
          // Send was clicked but LinkedIn never showed Pending: record for review, not SENT, and
          // never resend automatically (REVIEW_REQUIRED is not an approvable/sendable state).
          await prisma.connectionRequest.update({
            where: { id: payload.draftId },
            data: { status: 'REVIEW_REQUIRED', linkedinUrl: sendResult.profileUrl }
          }).catch((err: any) => console.error(`[Queue Worker] Could not mark ConnectionRequest ${payload.draftId} REVIEW_REQUIRED: ${err.message}`));
          jobResult = { reviewRequired: true, reason: 'Invite Send was clicked but not confirmed by LinkedIn. Check the profile before sending again.' };
          break;
        }
        try {
          await persistWithRetry(
            () => prisma.connectionRequest.update({
              where: { id: payload.draftId },
              data: { status: 'SENT', sentAt: new Date(), linkedinUrl: sendResult?.profileUrl }
            }),
            { context: `ConnectionRequest ${payload.draftId} marked SENT after a successful invite to ${draft.name}` }
          );
        } catch (persistErr: any) {
          console.error(`[Queue Worker] Connection invite to ${draft.name} was sent successfully on LinkedIn, but recording the SENT status failed after retries (see RECONCILIATION NEEDED log above). Not treating this job as failed.`);
        }
        break;
      }

      case 'SEND_COMMENT_REPLY': {
        const comment = await prisma.commentSuggestion.findUnique({ where: { id: payload.draftId } });
        if (!comment) {
          throw new Error(`CommentSuggestion ${payload.draftId} not found — cannot determine which account to send from.`);
        }
        await assertNoUserCompanyWorkspace(comment.userId);
        await withAccountLock(comment.userId, async () => {
          if (!await claimApprovedDraft('commentSuggestion', payload.draftId)) {
            jobResult = { skipped: true, reason: 'Comment reply was already sent or is being sent elsewhere.' };
            return;
          }
          await automationService.sendCommentReply(payload.draftId, payload.replyText);
        });
        break;
      }

      case 'SEND_PROSPECT_CONNECT': {
        const prospect = await prisma.prospect.findUnique({ where: { id: payload.prospectId } });
        if (!prospect) {
          throw new Error(`Prospect ${payload.prospectId} not found — cannot determine which account to send from.`);
        }
        await assertNoUserCompanyWorkspace(prospect.userId);
        const result = await withAccountLock(prospect.userId, () => executeProspectConnection(payload.prospectId));
        if (result.status === 'FAILED' || result.status === 'BLOCKED') {
          throw new Error(result.errorMessage || `Prospect connection ended with status ${result.status}`);
        }
        break;
      }

      case 'LAUNCH_BROWSER': {
        // Deliberately executed only here, in the standalone worker process — never from
        // a route handler in the nodemon-supervised server. nodemon kills every process in
        // its watched tree (not just the one it directly manages) on every file-save
        // restart; a browser launched as a descendant of that tree dies with it. The
        // worker is started independently (see package.json's "worker" script) precisely
        // so the browser it launches survives server restarts.
        // Locked so this can't race the campaign runner/another job also calling
        // launchBrowser() for the same account at the same moment — both would otherwise see
        // "no existing browser" and could each launch their own competing Chromium instance.
        const accountKey = payload.accountId || payload.userId;
        await withAccountLock(accountKey, async () => {
          await automationService.launchBrowser(payload.userId, payload.accountId);
          if (payload.accountId) {
            const verified = await automationService.verifyLinkedinSession(payload.userId, payload.accountId);
            await prisma.linkedInAccount.update({ where: { id: payload.accountId }, data: { status: verified ? 'CONNECTED' : 'DISCONNECTED' } });
          }
        });
        break;
      }

      case 'IMPORT_LINKEDIN_COOKIES': {
        const account = await prisma.linkedInAccount.findUnique({ where: { id: payload.accountId }, include: { chatAutomation: { select: { enabled: true } } } });
        if (!account || account.userId !== payload.userId || account.status === 'ARCHIVED') throw new Error('Managed account is unavailable for session import.');
        await withAccountLock(account.id, async () => {
          if (account.companyWorkspaceActive || account.chatAutomation?.enabled || await prisma.campaign.count({ where: { userId: account.userId, status: 'RUNNING' } })) {
            throw new Error('Pause campaigns, chat automation, and company mode before importing a session.');
          }
          try {
            await importLinkedinCookies(account.userId, account.id, payload.token);
            // Import alone does not prove that this is the intended person's account.
            // The administrator must inspect the live profile and confirm it via CHECK.
            await prisma.linkedInAccount.update({ where: { id: account.id }, data: { status: 'DISCONNECTED' } });
            await prisma.adminActivity.create({ data: { accountId: account.id, type: 'LINKEDIN_SESSION_IMPORTED', message: `LinkedIn session imported for ${account.name}; profile confirmation is still required.` } });
          } catch (error) {
            await prisma.linkedInAccount.update({ where: { id: account.id }, data: { status: 'DISCONNECTED' } }).catch(() => {});
            throw error;
          }
        });
        break;
      }

      case 'VERIFY_LINKEDIN_SESSION': {
        const account = await prisma.linkedInAccount.findUnique({ where: { id: payload.accountId }, include: { chatAutomation: { select: { enabled: true } } } });
        if (!account || account.userId !== payload.userId || account.status === 'ARCHIVED') throw new Error('Managed account is unavailable for session check.');
        await withAccountLock(account.id, async () => {
          if (account.companyWorkspaceActive || account.chatAutomation?.enabled || await prisma.campaign.count({ where: { userId: account.userId, status: 'RUNNING' } })) throw new Error('Pause campaigns, chat automation, and company mode before checking this session.');
          const verified = await automationService.verifyLinkedinSession(account.userId, account.id);
          await prisma.linkedInAccount.update({ where: { id: account.id }, data: { status: verified ? 'CONNECTED' : 'DISCONNECTED' } });
          if (!verified) throw new Error('LinkedIn did not confirm sign-in. Finish login or two-factor verification in the live browser.');
        });
        break;
      }

      case 'RESET_LINKEDIN_SESSION': {
        // "Sign out and forget": close the browser, delete its saved profile (cookies, storage),
        // and pause this account's running campaigns so nothing tries to work signed out.
        // Locked with the same key as LAUNCH/CLOSE, so it waits for any send in progress.
        const accountKey = payload.accountId || payload.userId;
        jobResult = await withAccountLock(accountKey, async () => {
          const accountId = await automationService.resolveAccountId(payload.userId, payload.accountId);
          await automationService.closeBrowser(payload.userId, accountId);
          const paused = await prisma.campaign.updateMany({
            where: { userId: payload.userId, status: 'RUNNING', OR: [{ accountId: null }, { accountId }] },
            data: { status: 'PAUSED' }
          });
          const cleared = deleteAccountProfile(accountId);
          await prisma.linkedInAccount.update({ where: { id: accountId }, data: { status: 'DISCONNECTED', cookiesJson: null, companyWorkspaceActive: false } });
          return { cleared, pausedCampaigns: paused.count };
        });
        break;
      }

      case 'CLOSE_BROWSER': {
        const accountKey = payload.accountId || payload.userId;
        await withAccountLock(accountKey, async () => {
          await automationService.closeBrowser(payload.userId, payload.accountId);
          if (payload.accountId) {
            await prisma.linkedInAccount.update({ where: { id: payload.accountId }, data: { status: 'DISCONNECTED', companyWorkspaceActive: false } });
          }
        });
        break;
      }

      case 'OPEN_COMPANY_PAGE': {
        const accountKey = payload.accountId || payload.userId;
        await withAccountLock(accountKey, async () => {
          try {
            const account = await prisma.linkedInAccount.findUnique({
              where: { id: payload.accountId },
              include: { chatAutomation: { select: { enabled: true } } }
            });
            if (!account || account.userId !== payload.userId) throw new Error('Managed account not found for company workspace.');
            if (!account.companyWorkspaceActive) throw new Error('Company mode ended before the browser opened.');
            const companyLinkedinUrl = normalizeCompanyPageUrl(account.companyLinkedinUrl);
            if (!companyLinkedinUrl) throw new Error('Save a valid LinkedIn Company Page URL before opening the company workspace.');
            const runningCampaigns = await prisma.campaign.count({ where: { accountId: account.id, status: 'RUNNING' } });
            const blocked = companyWorkspaceBlocker({
              archived: account.status === 'ARCHIVED',
              runningCampaigns,
              chatAutomationEnabled: Boolean(account.chatAutomation?.enabled)
            });
            if (blocked) throw new Error(blocked);
            jobResult = await automationService.openCompanyPage(account.userId, account.id, companyLinkedinUrl);
            await prisma.linkedInAccount.update({ where: { id: account.id }, data: { status: 'CONNECTED', companyWorkspaceActive: true } });
            await prisma.adminActivity.create({
              data: {
                accountId: account.id,
                type: 'COMPANY_WORKSPACE_OPENED',
                message: `Company workspace opened for ${account.companyName || companyLinkedinUrl}. LinkedIn actions remain manual.`,
                metadata: JSON.stringify({ companyLinkedinUrl })
              }
            });
          } catch (error) {
            // The route reserves Company mode before queuing. Release that reservation if the
            // browser cannot open, so a failed launch never leaves the account blocked.
            if (payload.accountId) {
              await prisma.linkedInAccount.update({ where: { id: payload.accountId }, data: { companyWorkspaceActive: false } }).catch(() => {});
            }
            throw error;
          }
        });
        break;
      }

      // Multi-platform posting: publish one claimed target (Telegram, Discord, Facebook,
      // Instagram, X or LinkedIn via OAuth). No browser, so no account lock. publishTarget records
      // its own outcome and never re-sends a target that already went live.
      case 'PUBLISH_TARGET': {
        const { publishTarget } = await import('../services/platforms/targetDispatcher');
        jobResult = await publishTarget(payload.targetId);
        break;
      }

      case 'PUBLISH_ACCOUNT_POST': {
        const post = await prisma.scheduledPost.findUnique({
          where: { id: payload.postId },
          include: { linkedInAccount: { select: { id: true, userId: true, name: true, status: true, companyWorkspaceActive: true } } }
        });
        if (!post || !post.linkedInAccount || post.linkedInAccount.id !== payload.accountId) {
          throw new Error('Publishing post was not found for the requested LinkedIn account.');
        }
        if (post.status === 'PUBLISHED') break;
        if (!isApprovedAccountPost(post.reviewStatus)) throw new Error('Approve this post before publishing it.');
        if (post.linkedInAccount.status === 'ARCHIVED') throw new Error('Archived accounts cannot publish.');
        if (post.linkedInAccount.companyWorkspaceActive) throw new Error('End manual Company mode before publishing from this account.');
        try {
          await prisma.scheduledPost.update({
            where: { id: post.id },
            data: { publishAttempts: { increment: 1 }, lastError: null }
          });
          const { publishPost } = await import('../services/publisher');
          jobResult = await withAccountLock(post.linkedInAccount.id, () => publishPost(post.id, post.linkedInAccount!.userId));
        } catch (error: any) {
          await prisma.scheduledPost.updateMany({ where: { id: post.id, status: { not: 'PUBLISHED' } }, data: { status: 'FAILED', lastError: error.message || String(error) } }).catch(() => {});
          throw error;
        }
        // The post is live on LinkedIn. Bookkeeping failures below must never turn it into a
        // FAILED post that an operator (or a retry) would publish a second time.
        try {
          await prisma.scheduledPost.update({ where: { id: post.id }, data: { publishedAt: new Date(), lastError: null } });
          await prisma.adminActivity.create({
            data: { accountId: post.linkedInAccount.id, type: 'ACCOUNT_POST_PUBLISHED', message: `Publishing post “${post.title}” was sent for ${post.linkedInAccount.name}.` }
          });
        } catch (bookkeepingErr: any) {
          console.error(`[Queue Worker] Post ${post.id} was published, but recording it failed:`, bookkeepingErr.message || bookkeepingErr);
        }
        break;
      }

      default:
        throw new Error(`Unknown job type: ${job.type}`);
    }

    // Mark as COMPLETED
    await prisma.job.update({
      where: { id: job.id },
      data: {
        status: 'COMPLETED',
        updatedAt: new Date(),
        result: jobResult !== undefined ? JSON.stringify(jobResult) : null
      }
    });
    console.log(`[Queue Worker] Job ${job.id} completed successfully.`);

  } catch (error: any) {
    const errorMessage = error.message || String(error);
    console.error(`[Queue Worker] Job ${job.id} failed:`, errorMessage);

    // Mark as FAILED
    await prisma.job.update({
      where: { id: job.id },
      data: {
        status: 'FAILED',
        error: errorMessage,
        attempts: job.attempts + 1,
        updatedAt: new Date()
      }
    });

    // Reset the underlying draft's status so it doesn't stay stuck on APPROVED forever —
    // that would both hide the failure from the user and permanently trip the duplicate-send
    // guard in routes/automation.ts, which treats APPROVED as "already in flight, don't resend."
    try {
      const payload = JSON.parse(job.payload);
      // Guarded so a draft already recorded as REPLIED/SENT is never turned back into FAILED
      // (which would re-enable the resend button for a message that went out).
      const inFlight = { status: { in: ['APPROVED', 'PROCESSING'] } };
      if (job.type === 'SEND_REPLY' && payload.draftId) {
        await prisma.suggestedReply.updateMany({ where: { id: payload.draftId, ...inFlight }, data: { status: 'FAILED' } });
      } else if (job.type === 'SEND_CONNECT' && payload.draftId) {
        await prisma.connectionRequest.updateMany({ where: { id: payload.draftId, ...inFlight }, data: { status: 'FAILED' } });
      } else if ((job.type === 'SEND_COMMENT_REPLY' || job.type === 'SEND_OUTBOUND_COMMENT') && payload.draftId) {
        await prisma.commentSuggestion.updateMany({ where: { id: payload.draftId, ...inFlight }, data: { status: 'FAILED' } });
      } else if (job.type === 'SEND_PROSPECT_CONNECT' && payload.prospectId) {
        // executeProspectConnection already persists its own outcome on every path (including
        // failure) — this is defense-in-depth only, for the case it throws before reaching that.
        await prisma.prospect.update({ where: { id: payload.prospectId }, data: { status: 'FAILED', errorMessage } }).catch(() => {});
      } else if (job.type === 'PUBLISH_ACCOUNT_POST' && payload.postId) {
        await prisma.scheduledPost.updateMany({ where: { id: payload.postId, status: { not: 'PUBLISHED' } }, data: { status: 'FAILED', lastError: errorMessage } }).catch(() => {});
      }
    } catch (resetErr) {
      console.error(`[Queue Worker] Failed to reset draft status after job ${job.id} failure:`, resetErr);
    }

    // Rethrow so BullMQ records this as a failed job (visible in its own metrics/removeOnFail
    // window) — attempts:1 (set in queue.ts) means it will NOT be automatically retried.
    throw error;
  }
}

const INTERRUPTED_SEND_NOTE = 'Interrupted by a worker restart. The action may already have happened on LinkedIn — check before sending again.';
// The scheduler cron runs in the API process; only a claim this old is treated as abandoned.
const STALE_POST_CLAIM_MS = 15 * 60_000;

/**
 * Boot recovery for the job queue. A job that was PROCESSING when the worker died may already
 * have sent its message, so its draft is moved to FAILED (visible, manually re-sendable) rather
 * than left APPROVED forever, and is never re-queued automatically.
 */
export async function recoverInterruptedQueueWork() {
  const interrupted = await prisma.job.findMany({ where: { status: 'PROCESSING' }, select: { id: true, type: true, payload: true } });
  if (interrupted.length) {
    await prisma.job.updateMany({
      where: { id: { in: interrupted.map(job => job.id) }, status: 'PROCESSING' },
      data: { status: 'FAILED', error: 'Interrupted by server restart', updatedAt: new Date() }
    });
    console.log(`[Queue Worker] Recovered ${interrupted.length} stuck PROCESSING jobs.`);
  }

  const inFlight = { status: { in: ['APPROVED', 'PROCESSING'] } };
  for (const job of interrupted) {
    let payload: any;
    try { payload = JSON.parse(job.payload); } catch { continue; }
    try {
      if (job.type === 'SEND_REPLY' && payload?.draftId) {
        await prisma.suggestedReply.updateMany({ where: { id: payload.draftId, ...inFlight }, data: { status: 'FAILED' } });
      } else if (job.type === 'SEND_CONNECT' && payload?.draftId) {
        await prisma.connectionRequest.updateMany({ where: { id: payload.draftId, ...inFlight }, data: { status: 'FAILED' } });
      } else if ((job.type === 'SEND_COMMENT_REPLY' || job.type === 'SEND_OUTBOUND_COMMENT') && payload?.draftId) {
        await prisma.commentSuggestion.updateMany({ where: { id: payload.draftId, ...inFlight }, data: { status: 'FAILED' } });
      } else if (job.type === 'PUBLISH_TARGET' && payload?.targetId) {
        // Interrupted mid-publish: it may be live. Never re-sent automatically; the user checks and retries.
        const { failInterruptedTarget } = await import('../services/platforms/targetDispatcher');
        await failInterruptedTarget(payload.targetId);
      } else if (job.type === 'PUBLISH_ACCOUNT_POST' && payload?.postId) {
        await prisma.scheduledPost.updateMany({ where: { id: payload.postId, status: 'PROCESSING' }, data: { status: 'FAILED', lastError: INTERRUPTED_SEND_NOTE } });
      }
    } catch (err: any) {
      console.error(`[Queue Worker] Could not release the draft for interrupted job ${job.id}:`, err.message || err);
    }
  }

  // Posts claimed by the publisher (account posts, or legacy LOCAL-engine posts) and abandoned
  // by a crash. Legacy posts of N8N-engine users stay PROCESSING: n8n completes those itself.
  const stale = await prisma.scheduledPost.updateMany({
    where: {
      status: 'PROCESSING',
      updatedAt: { lt: new Date(Date.now() - STALE_POST_CLAIM_MS) },
      // Multi-platform posts derive their status from their targets (see failInterruptedTarget).
      targets: { none: {} },
      OR: [
        { linkedInAccountId: { not: null } },
        { user: { autopilotConfig: { is: null } } },
        { user: { autopilotConfig: { is: { automationEngine: { not: 'N8N' } } } } }
      ]
    },
    data: { status: 'FAILED', lastError: INTERRUPTED_SEND_NOTE }
  });
  if (stale.count) console.log(`[Queue Worker] Marked ${stale.count} interrupted post publication(s) FAILED for review.`);
}

const SHUTDOWN_GRACE_MS = 90_000;

/**
 * SIGTERM/SIGINT: stop taking new work, let the in-flight job and prospect finish (bounded),
 * then exit. Browsers are intentionally left running (automation.ts launches them with
 * handleSIGTERM:false so they survive worker restarts).
 */
export function installGracefulShutdown(worker: { close: () => Promise<void> }, exit: (code: number) => void = code => process.exit(code)) {
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Queue Worker] ${signal} received — finishing in-flight work (up to ${SHUTDOWN_GRACE_MS / 1000}s)...`);
    requestCampaignRunnerStop();
    const deadline = Date.now() + SHUTDOWN_GRACE_MS;
    const bounded = <T>(promise: Promise<T>) => Promise.race([
      promise.then(() => true, () => true),
      new Promise<boolean>(resolve => setTimeout(() => resolve(false), Math.max(0, deadline - Date.now())).unref())
    ]);
    const [jobsDone, campaignsIdle] = await Promise.all([
      bounded(worker.close()),
      waitForCampaignRunnerIdle(Math.max(0, deadline - Date.now()))
    ]);
    if (!jobsDone || !campaignsIdle) {
      console.error('[Queue Worker] Grace period ended with work still running; boot recovery will hold it for review.');
    }
    exit(0);
  };
  process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
  process.once('SIGINT', () => { void shutdown('SIGINT'); });
  return shutdown;
}

async function startWorker() {
  console.log('[Queue Worker] Background queue worker initialized. Running boot recovery...');

  // The operations console reads this record instead of guessing worker health from the age of
  // the last campaign. An idle worker is healthy; a missing or stale heartbeat is not.
  const workerStartedAt = new Date();
  const renewHeartbeat = async (includeStart = false) => {
    try {
      await prisma.workerHeartbeat.upsert({
        where: { id: 'queue-worker' },
        create: { id: 'queue-worker', startedAt: workerStartedAt },
        update: includeStart ? { startedAt: workerStartedAt, updatedAt: new Date() } : { updatedAt: new Date() }
      });
    } catch (err: any) {
      // Health reporting must never stop the real queue worker from serving campaigns.
      console.error('[Queue Worker] Failed to renew health heartbeat:', err.message);
    }
  };
  await renewHeartbeat(true);
  const heartbeatTimer = setInterval(() => { void renewHeartbeat(); }, 15_000);
  heartbeatTimer.unref();

  // This worker is the process that spawns Xvfb/x11vnc, so it's the only one whose PID
  // checks mean anything — sweep out sidecars left by a previous container so the backend
  // stops reporting those dead sessions as RUNNING.
  if (AUTOMATION_USE_XVFB) {
    try {
      cleanStaleSidecars();
    } catch (err: any) {
      console.error('[Queue Worker] Stale display sweep failed:', err.message);
    }
  }

  try {
    await recoverInterruptedQueueWork();
  } catch (err: any) {
    console.error('[Queue Worker] Failed to run boot recovery:', err.message);
  }

  // The campaign runner (10s tick processing RUNNING campaigns) lives here, not in the API
  // server process — see the note in server.ts for why. This is the only process that can
  // actually reach a real Puppeteer browser handle for an account.
  await startCampaignRunner();
  console.log('[Queue Worker] Campaign runner started.');

  // concurrency: 1 — preserves the pre-BullMQ worker's behavior exactly (one job at a time,
  // globally, never two jobs running concurrently in this process). withAccountLock's per-account
  // serialization was designed against that assumption; raising this would need that reviewed
  // first, not as a side effect of this migration.
  const worker = new Worker(
    QUEUE_NAME,
    async (bullJob: BullJob) => {
      await processJob(bullJob.data.jobId);
    },
    { connection: createRedisConnection(), concurrency: 1 }
  );

  worker.on('error', (err) => {
    console.error('[Queue Worker] Worker-level error:', err);
  });
  installGracefulShutdown(worker);

  console.log('[Queue Worker] Listening for jobs...');
  return worker;
}

// Start immediately if run directly
if (require.main === module) {
  startWorker().catch(err => {
    console.error('[Queue Worker] Failed to start safely:', err);
    process.exit(1);
  });
}

export { startWorker };
