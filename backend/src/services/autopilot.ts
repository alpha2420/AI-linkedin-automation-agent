import prisma from '../db';
import { runDueEngagement, runDueEngagementLocked } from './engagement/sweep';
import { replyAllUnreadChats, replyActiveChat, acceptPendingInvites, getBrowserStatus, sendInvite, sendCommentReply } from './automation';
import { queueJob } from '../queue/queue';
import { withAccountLock } from './accountLock';
import { persistWithRetry } from './persistOutcome';
import { safeFetch } from './urlSafety';
import { validateN8nWebhookUrl } from './n8nWebhookSafety';
import { isWithinCampaignSchedule } from './campaignSchedule';
import { dayBoundsInTimezone } from './campaignRunner';
import { commentSyncDue, syncPostComments } from './commentSync';
import { postStatsDue, syncPostStats } from './postStats';
import { accountInviteAllowance } from './inviteBudget';

const DAILY_CAP = 15; // Must match DAILY_LIMIT in connections route

// Per-user runtime state — every enabled account gets its own independent loop.
interface RuntimeState {
  intervalId: NodeJS.Timeout | null;
  currentStatus: 'ACTIVE' | 'SLEEPING' | 'OFF' | 'SWEEPING';
  lastRunTime: Date | null;
}
const runtimeState = new Map<string, RuntimeState>();

function getRuntimeState(userId: string): RuntimeState {
  let state = runtimeState.get(userId);
  if (!state) {
    state = { intervalId: null, currentStatus: 'OFF', lastRunTime: null };
    runtimeState.set(userId, state);
  }
  return state;
}

// Fetch (or lazily create) this user's autopilot config row.
async function getConfig(userId: string) {
  let config = await prisma.autopilotConfig.findUnique({ where: { userId } });
  if (!config) {
    config = await prisma.autopilotConfig.create({ data: { userId } });
  }
  return config;
}

// User-level automation follows the user's timezone (or their default managed account's),
// never the worker host's clock.
export async function resolveUserTimezone(userId: string): Promise<string> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { timezone: true } });
  const account = user?.timezone ? null : await prisma.linkedInAccount.findFirst({
    where: { userId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { timezone: true }
  });
  const candidate = user?.timezone || account?.timezone || 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return 'UTC';
  }
}

const pad2 = (n: number) => String(n).padStart(2, '0');

// Check if the current local hour is within human active hours. Supports overnight windows
// (e.g. 22 -> 6) and treats 0 -> 24 as all day.
export function isWithinActiveHours(config: { activeHoursStart: number; activeHoursEnd: number }, timezone = 'UTC', now = new Date()): boolean {
  const start = Math.trunc(config.activeHoursStart);
  const end = Math.trunc(config.activeHoursEnd);
  if (!(start >= 0 && start <= 24 && end >= 0 && end <= 24)) return false;
  if (start % 24 === end % 24) return start !== end; // 0-24 is all day; 8-8 is never.
  return isWithinCampaignSchedule({
    workingDays: 'Sun,Mon,Tue,Wed,Thu,Fri,Sat',
    workingHours: `${pad2(start % 24)}:00-${pad2(end % 24)}:00`,
    timezone
  }, now);
}

// Connection invites the autopilot actually delivered today (user-local day). Drafts do not
// count. Legacy SENT rows from before sentAt existed fall back to their creation time.
export async function countAutopilotSendsToday(userId: string, timezone: string, now = new Date()): Promise<number> {
  const { start, end } = dayBoundsInTimezone(now, timezone);
  return prisma.connectionRequest.count({
    where: {
      userId,
      OR: [
        { sentAt: { gte: start, lt: end } },
        { sentAt: null, status: { in: ['SENT', 'ACCEPTED'] }, createdAt: { gte: start, lt: end } }
      ]
    }
  });
}

// Post types to rotate through automatically
const AUTO_POST_TYPES = ['Thought Leadership', 'Storytelling', 'Technical', 'Product Launch'];
const AUTO_POST_TOPICS = [
  'lessons learned in my industry',
  'a recent challenge and how we solved it',
  'trends shaping the future of our field',
  'what most people get wrong about our space',
  'a win we had this week',
  'our approach to building better products'
];

// Auto-generate and publish a LinkedIn post
async function autoPostToLinkedIn(userId: string): Promise<{ posted: boolean; reason?: string; title?: string }> {
  const config = await getConfig(userId);
  const intervalMs = (config.autoPostIntervalHours || 8) * 60 * 60 * 1000;

  // Check when last auto-post was made
  const lastPost = await prisma.scheduledPost.findFirst({
    where: { userId, linkedInAccountId: null, status: 'PUBLISHED' },
    orderBy: { updatedAt: 'desc' }
  });

  if (lastPost) {
    const hoursSince = (Date.now() - new Date(lastPost.updatedAt).getTime());
    if (hoursSince < intervalMs) {
      const hoursLeft = Math.round((intervalMs - hoursSince) / 3600000);
      console.log(`[Autopilot] Auto-post skipped for user ${userId} — next post in ~${hoursLeft}h (interval: ${config.autoPostIntervalHours}h).`);
      return { posted: false, reason: `next_post_in_${hoursLeft}h` };
    }
  }

  // Load user memory + knowledge base
  const memory = await prisma.aIMemory.findUnique({ where: { userId } });
  const user = await prisma.user.findUnique({ where: { id: userId } });

  if (!user) return { posted: false, reason: 'user_not_found' };

  // Pick a rotating post type + topic
  const postType = AUTO_POST_TYPES[Math.floor(Date.now() / 1000) % AUTO_POST_TYPES.length];
  const topic = AUTO_POST_TOPICS[Math.floor(Date.now() / 1000) % AUTO_POST_TOPICS.length];

  console.log(`[Autopilot] Auto-generating "${postType}" post about "${topic}" for user ${userId}...`);

  // Generate post content via Gemini
  const { generatePost } = await import('./ai/service');
  // Strip null values (Prisma returns null; MemoryContext uses undefined)
  const memCtx = memory ? Object.fromEntries(
    Object.entries(memory).map(([k, v]) => [k, v === null ? undefined : v])
  ) : {};
  const content = await generatePost(memCtx as any, postType, topic, 'This is an auto-generated post. Make it feel spontaneous and authentic.');
  const title = `Auto: ${postType} — ${new Date().toLocaleDateString()}`;

  // Save to DB first
  const saved = await prisma.scheduledPost.create({
    data: {
      userId,
      title,
      content,
      scheduledTime: new Date(),
      status: 'DRAFT'
    }
  });

  // Publish to LinkedIn if OAuth token available
  if (user.linkedinAccessToken && user.linkedinId) {
    try {
      if (user.linkedinAccessToken.startsWith('mock_')) {
        // Sandbox mode
        console.log(`[Autopilot] [SANDBOX] Auto-post published: "${title}"`);
        await prisma.scheduledPost.update({ where: { id: saved.id }, data: { status: 'PUBLISHED' } });
      } else {
        const shareBody = {
          author: `urn:li:person:${user.linkedinId}`,
          lifecycleState: 'PUBLISHED',
          specificContent: {
            'com.linkedin.ugc.ShareContent': {
              shareCommentary: { text: content },
              shareMediaCategory: 'NONE'
            }
          },
          visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' }
        };
        const resp = await fetch('https://api.linkedin.com/v2/ugcPosts', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${user.linkedinAccessToken}`,
            'Content-Type': 'application/json',
            'X-Restli-Protocol-Version': '2.0.0'
          },
          body: JSON.stringify(shareBody)
        });
        if (!resp.ok) throw new Error(`LinkedIn API ${resp.status}`);
        await prisma.scheduledPost.update({ where: { id: saved.id }, data: { status: 'PUBLISHED' } });
        console.log(`[Autopilot] Auto-post published to LinkedIn: "${title}"`);
      }

      await prisma.analyticsLog.create({
        data: {
          userId,
          actionType: 'auto_post_published',
          details: JSON.stringify({ title, postType, topic })
        }
      });

      return { posted: true, title };
    } catch (err: any) {
      console.error('[Autopilot] Auto-post LinkedIn publish failed:', err.message);
      // Keep as DRAFT so user can manually publish
      return { posted: false, reason: 'linkedin_api_error' };
    }
  } else {
    console.log('[Autopilot] Auto-post saved as DRAFT — no LinkedIn OAuth token. Connect LinkedIn to enable auto-publishing.');
    return { posted: false, reason: 'no_oauth_token' };
  }
}

/**
 * Shared push for the N8N automation engine. Each of the (now 5) webhook types previously
 * duplicated this exact fetch/status-flip/catch shape inline — factored out here while adding
 * one real fix along the way: none of the original 4 blocks ever checked the HTTP response
 * status, so a 4xx/5xx from n8n was silently treated as success (only a network-level throw
 * triggered a revert). `markProcessing`/`markFailed` let each call site keep its own status
 * transitions and payload shape exactly as before.
 */
async function sendN8nWebhook(
  webhookUrl: string | null | undefined,
  payload: Record<string, any>,
  markProcessing: () => Promise<void>,
  markFailed: (errorMessage: string) => Promise<void>
): Promise<void> {
  if (!webhookUrl) return;
  try {
    await markProcessing();
    const destination = validateN8nWebhookUrl(webhookUrl);
    if (!destination) throw new Error('Webhook URL is missing.');
    const { response: resp } = await safeFetch(destination, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000)
    }, 0);
    if (!resp.ok) {
      throw new Error(`n8n webhook responded with HTTP ${resp.status}`);
    }
  } catch (err: any) {
    console.error('[Autopilot] [N8N] Webhook failed:', err?.name || 'request failed');
    await markFailed('Webhook request failed or its destination is not allowed. Check the server allowlist and n8n status.');
  }
}

// Core sweep execution (actual workspace action helper) — always scoped to one user's own config/state.
export async function executeAutopilotSweepLocal(userId: string) {
  const config = await getConfig(userId);
  const state = getRuntimeState(userId);
  if (!config.enabled) {
    return;
  }

  // Autopilot is user-scoped while Company mode is account-scoped. Stop the user-level
  // sweep whenever any of that user's managed accounts is reserved for manual Page work;
  // otherwise the legacy/default-account path could drive a browser the administrator is using.
  const companyWorkspace = await prisma.linkedInAccount.findFirst({
    where: { userId, companyWorkspaceActive: true },
    select: { name: true }
  });
  if (companyWorkspace) {
    console.log(`[Autopilot] Skipping user ${userId}: Company Page workspace is active for ${companyWorkspace.name}.`);
    state.currentStatus = 'ACTIVE';
    return;
  }

  // Check scheduling active hours
  const timezone = await resolveUserTimezone(userId);
  if (!isWithinActiveHours(config, timezone)) {
    console.log(`[Autopilot] User ${userId} outside active hours. Skipping local execution...`);
    return;
  }


  state.lastRunTime = new Date();
  console.log(`[Autopilot Worker] Starting active sweep for user ${userId} at ${state.lastRunTime.toISOString()}...`);

  try {
    if (config.automationEngine === 'N8N') {
      console.log(`[Autopilot] [N8N] Running sweep via n8n integration webhooks for user ${userId}...`);

      // 1. Scheduled posts due for publishing
      const pendingPosts = await prisma.scheduledPost.findMany({
        where: { userId, linkedInAccountId: null, status: 'SCHEDULED', scheduledTime: { lte: new Date() } }
      });
      for (const post of pendingPosts) {
        console.log(`[Autopilot] [N8N] Triggering post publish webhook for post ${post.id}`);
        await sendN8nWebhook(
          config.n8nPublishPostWebhook,
          { action: 'publish_post', postId: post.id, title: post.title, content: post.content },
          async () => { await prisma.scheduledPost.update({ where: { id: post.id }, data: { status: 'PROCESSING' } }); },
          async () => { await prisma.scheduledPost.update({ where: { id: post.id }, data: { status: 'SCHEDULED' } }); }
        );
      }

      // 2. Connection Requests (status: 'APPROVED')
      const pendingConnections = await prisma.connectionRequest.findMany({
        where: { userId, status: 'APPROVED' }
      });
      for (const conn of pendingConnections) {
        console.log(`[Autopilot] [N8N] Triggering connection webhook for ${conn.name}`);
        await sendN8nWebhook(
          config.n8nSendConnectionWebhook,
          { action: 'send_connection', connectionId: conn.id, name: conn.name, title: conn.title, company: conn.company, message: conn.message },
          async () => { await prisma.connectionRequest.update({ where: { id: conn.id }, data: { status: 'PROCESSING' } }); },
          async () => { await prisma.connectionRequest.update({ where: { id: conn.id }, data: { status: 'APPROVED' } }); }
        );
      }

      // 3. Inbox Replies (status: 'APPROVED')
      // Re-engagement drafts are sent only by this app (it rechecks the thread first).
      const pendingReplies = await prisma.suggestedReply.findMany({
        where: { userId, status: 'APPROVED', kind: { not: 'REENGAGE' } }
      });
      for (const reply of pendingReplies) {
        console.log(`[Autopilot] [N8N] Triggering message reply webhook for ${reply.senderName}`);
        await sendN8nWebhook(
          config.n8nReplyMessageWebhook,
          { action: 'reply_message', replyId: reply.id, senderName: reply.senderName, linkedinUrl: reply.linkedinUrl, suggestedText: reply.suggestedText },
          async () => { await prisma.suggestedReply.update({ where: { id: reply.id }, data: { status: 'PROCESSING' } }); },
          async () => { await prisma.suggestedReply.update({ where: { id: reply.id }, data: { status: 'APPROVED' } }); }
        );
      }

      // 4. Comment Replies (status: 'APPROVED')
      // Outbound comments (engagement autopilot) are posted only by this app.
      const pendingComments = await prisma.commentSuggestion.findMany({
        where: { userId, status: 'APPROVED', kind: 'REPLY' }
      });
      for (const comment of pendingComments) {
        console.log(`[Autopilot] [N8N] Triggering comment reply webhook for commenter ${comment.commenterName}`);
        await sendN8nWebhook(
          config.n8nReplyCommentWebhook,
          { action: 'reply_comment', commentId: comment.id, postUrl: comment.postUrl, commenterName: comment.commenterName, suggestedReply: comment.suggestedReply },
          async () => { await prisma.commentSuggestion.update({ where: { id: comment.id }, data: { status: 'PROCESSING' } }); },
          async () => { await prisma.commentSuggestion.update({ where: { id: comment.id }, data: { status: 'APPROVED' } }); }
        );
      }

      // 5. Qualified prospects ready for CRM push (qualification: 'QUALIFIED', not yet synced).
      // Includes FAILED (not just NOT_SYNCED) so a transient failure retries on the next sweep —
      // the other 4 blocks above get this for free by reverting to the same status their own
      // "pending" query matches; this one uses a distinct FAILED status instead (so the UI can
      // show it separately from "never attempted"), so the retry has to be explicit here.
      const pendingCrmPushes = await prisma.prospect.findMany({
        where: { userId, qualification: 'QUALIFIED', crmSyncStatus: { in: ['NOT_SYNCED', 'FAILED'] } }
      });
      for (const prospect of pendingCrmPushes) {
        console.log(`[Autopilot] [N8N] Triggering qualified-lead webhook for ${prospect.name || prospect.linkedinUrl}`);
        await sendN8nWebhook(
          config.n8nQualifiedLeadWebhook,
          {
            action: 'qualified_lead',
            prospectId: prospect.id,
            name: prospect.name,
            linkedinUrl: prospect.linkedinUrl,
            headline: prospect.headline,
            currentTitle: prospect.currentTitle,
            currentCompany: prospect.currentCompany,
            qualificationReason: prospect.qualificationReason,
            status: prospect.status
          },
          async () => { await prisma.prospect.update({ where: { id: prospect.id }, data: { crmSyncStatus: 'PENDING' } }); },
          async () => { await prisma.prospect.update({ where: { id: prospect.id }, data: { crmSyncStatus: 'FAILED' } }); }
        );
      }

      // Handle autoPostToLinkedIn if autoPostEnabled
      const freshConfig = await getConfig(userId);
      if (freshConfig.autoPostEnabled) {
        console.log('[Autopilot] [N8N] Checking auto-post schedule...');
        try {
          const postResult = await autoPostToLinkedIn(userId);
          if (postResult.posted) {
            console.log(`[Autopilot] [N8N] Auto-posted: "${postResult.title}"`);
          }
        } catch (e: any) {
          console.log(`[Autopilot] [N8N] Auto-post skipped: ${e.message || e}`);
        }
      }

      state.currentStatus = 'ACTIVE';
      return;
    }

    // Daily cap reached (LOCAL engine sends invites itself): pause until the next local day
    // instead of switching autopilot off.
    // The shared per-account budget: counts campaign, single, Co-Pilot and lead-finder invites,
    // and applies the weekly limit, new-account warm-up and low-acceptance slow-down.
    const allowance = await accountInviteAllowance(userId, null);
    const inviteCap = Math.min(DAILY_CAP, allowance.remainingToday);
    let sentToday = 0;
    if (inviteCap <= 0) {
      console.log(`[Autopilot] No invites left for user ${userId}: ${allowance.blocked || 'daily limit reached'} Paused until there is room again.`);
      // Engagement has its own budgets: still run it when due (checks the browser and takes the lock itself).
      await runDueEngagementLocked(userId);
      state.currentStatus = 'SLEEPING';
      return;
    }

    // 1. Check browser is open — do NOT auto-launch. Only the user can open the browser.
    const status = await getBrowserStatus(userId);
    if (status.status !== 'RUNNING') {
      console.log(`[Autopilot] Browser is not running for user ${userId}. Skipping sweep — please click "Launch Automation" to start the browser.`);
      state.currentStatus = 'ACTIVE';
      return;
    }

    // 2-7b. Everything below actually drives the shared browser for this account — locked as
    // one atomic unit per user so it can never interleave with the campaign runner's connect
    // flow (or another overlapping sweep) opening/driving a different tab on the same account
    // at the same time. See accountLock.ts for why that matters beyond just tab-state safety.
    await withAccountLock(userId, async () => {
      // 2. Check and reply to active chat if open
      console.log(`[Autopilot] Checking active open chat for user ${userId}...`);
      try {
        const activeReplyResult = await replyActiveChat(userId, false);
        if (activeReplyResult && (activeReplyResult as any).replied !== false) {
          console.log('[Autopilot] Replied to active open chat.');
        }
      } catch (e: any) {
        console.log(`[Autopilot] Active chat reply check skipped: ${e.message || e}`);
      }

      // 3. Perform message sweeps (replies to unread chats) — isolated so a failure here
      // (e.g. CAPTCHA, selector drift) doesn't skip steps 4-8 for the rest of this cycle.
      console.log(`[Autopilot] Checking unread inbox messages for user ${userId}...`);
      try {
        const replyResult = await replyAllUnreadChats(userId);
        console.log(`[Autopilot] Replied to ${replyResult.repliedCount} unread chats.`);
      } catch (e: any) {
        console.error(`[Autopilot] Unread message sweep failed for user ${userId}:`, e.message || e);
      }

      // 3b. New comments on the user's recent posts → Inbox drafts. Read-only and rate-limited
      // (every couple of hours), isolated like step 3.
      if (commentSyncDue(userId)) {
        try {
          const synced = await syncPostComments(userId);
          console.log(`[Autopilot] Comment check: ${synced.added} new comment(s) on ${synced.posts} recent post(s).`);
        } catch (e: any) {
          console.error(`[Autopilot] Comment check failed for user ${userId}:`, e.message || e);
        }
      }

      // 3c. Post numbers (views, reactions, comments) every few hours. Read-only.
      if (postStatsDue(userId)) {
        try {
          const stats = await syncPostStats(userId);
          console.log(`[Autopilot] Post numbers: ${stats.updated} post(s) updated.`);
        } catch (e: any) {
          console.error(`[Autopilot] Post numbers check failed for user ${userId}:`, e.message || e);
        }
      }

      // 3d. Engagement autopilot (likes / comment drafts on relevant posts, quiet conversations),
      // when enabled and due. Has its own budgets, pacing and pause rules; never throws.
      await runDueEngagement(userId);

      // 4. Perform invite sweeps (accept pending invitations & welcome note) — isolated for
      // the same reason as step 3.
      console.log(`[Autopilot] Checking incoming connection requests for user ${userId}...`);
      try {
        const acceptResult = await acceptPendingInvites(userId);
        console.log(`[Autopilot] Accepted ${acceptResult.acceptedCount} connection invites.`);
      } catch (e: any) {
        console.error(`[Autopilot] Invite acceptance sweep failed for user ${userId}:`, e.message || e);
      }

      // 5. Send manually-approved connection drafts (parity with the N8N branch above,
      // which already does this via webhook — LOCAL mode sends directly instead).
      const approvedConnections = await prisma.connectionRequest.findMany({
        where: { userId, status: 'APPROVED' }
      });
      for (const conn of approvedConnections) {
        if (sentToday >= inviteCap) {
          console.log(`[Autopilot] Invite budget for now used up (${allowance.today + sentToday} today, ${allowance.week + sentToday}/${allowance.weeklyLimit} this week); remaining approved invites wait.`);
          break;
        }
        // The same APPROVED row may also have a queued SEND_CONNECT job. Exactly one sender
        // wins this claim; the other skips it.
        const claimed = await prisma.connectionRequest.updateMany({ where: { id: conn.id, status: 'APPROVED' }, data: { status: 'PROCESSING' } });
        if (claimed.count !== 1) continue;
        let sendResult: { profileUrl: string; outcome?: 'SENT' | 'SEND_UNCONFIRMED' } | undefined;
        try {
          console.log(`[Autopilot] Sending approved connection draft to ${conn.name}...`);
          sendResult = await sendInvite(userId, conn.name, conn.message, conn.linkedinUrl);
        } catch (err: any) {
          console.error(`[Autopilot] Failed to send approved connection draft to ${conn.name}:`, err.message);
          // FAILED is visible and can be re-sent deliberately; never retried automatically
          // because the invite may have gone out before the error.
          await prisma.connectionRequest.updateMany({ where: { id: conn.id, status: 'PROCESSING' }, data: { status: 'FAILED' } }).catch(() => {});
          continue;
        }
        sentToday++;
        if (sendResult.outcome === 'SEND_UNCONFIRMED') {
          // Clicked but not confirmed by LinkedIn: needs a human check, never an automatic resend.
          await prisma.connectionRequest.updateMany({ where: { id: conn.id, status: 'PROCESSING' }, data: { status: 'REVIEW_REQUIRED', linkedinUrl: sendResult.profileUrl } }).catch(() => {});
          console.warn(`[Autopilot] Invite to connection draft ${conn.id} was not confirmed by LinkedIn; marked REVIEW_REQUIRED.`);
          continue;
        }

        // The invite above already went out on LinkedIn — recording SENT here is bookkeeping
        // only. Retried to ride out transient SQLite lock contention, and deliberately not
        // rethrown even on exhaustion — this loop has no outer status-reset logic to trip
        // (unlike queueWorker.ts's SEND_CONNECT case), so swallowing here just means the row
        // stays at APPROVED with a loud RECONCILIATION log instead of the prior silent drift.
        // The row was claimed as PROCESSING above, so even if this write fails it can never be
        // picked up again as APPROVED and sent twice.
        try {
          await persistWithRetry(
            () => prisma.connectionRequest.update({ where: { id: conn.id }, data: { status: 'SENT', sentAt: new Date(), linkedinUrl: sendResult?.profileUrl } }),
            { context: `ConnectionRequest ${conn.id} marked SENT after a successful autopilot invite to ${conn.name}` }
          );
        } catch (persistErr: any) {
          console.error(`[Autopilot] Connection invite to ${conn.name} was sent successfully on LinkedIn, but recording the SENT status failed after retries (see RECONCILIATION NEEDED log above).`);
        }
      }

      // 6. Send manually-approved comment replies (same parity as above)
      // Outbound comments are posted by the SEND_OUTBOUND_COMMENT job / feed run (daily limit).
      const approvedComments = await prisma.commentSuggestion.findMany({
        where: { userId, status: 'APPROVED', kind: 'REPLY' }
      });
      for (const comment of approvedComments) {
        const claimed = await prisma.commentSuggestion.updateMany({ where: { id: comment.id, status: 'APPROVED' }, data: { status: 'PROCESSING' } });
        if (claimed.count !== 1) continue;
        try {
          console.log(`[Autopilot] Sending approved comment reply to ${comment.commenterName}...`);
          // sendCommentReply already wraps its own post-send status-update write in
          // persistWithRetry and swallows a post-retry-exhaustion persist failure locally
          // (see automation.ts) — no separate status-update write needed here, unlike the
          // connection-request loop above where the persist happens directly in this file.
          await sendCommentReply(comment.id);
        } catch (err: any) {
          console.error(`[Autopilot] Failed to send approved comment reply to ${comment.commenterName}:`, err.message);
          await prisma.commentSuggestion.updateMany({ where: { id: comment.id, status: 'PROCESSING' }, data: { status: 'FAILED' } }).catch(() => {});
        }
      }

      // 7. Auto-post to LinkedIn if enabled
      const freshConfig = await getConfig(userId);
      if (freshConfig.autoPostEnabled) {
        console.log('[Autopilot] Checking auto-post schedule...');
        try {
          const postResult = await autoPostToLinkedIn(userId);
          if (postResult.posted) {
            console.log(`[Autopilot] Auto-posted: "${postResult.title}"`);
          }
        } catch (e: any) {
          console.log(`[Autopilot] Auto-post skipped: ${e.message || e}`);
        }
      }

      // 7b. Discover + qualify new prospects from post engagement, if enabled. Self-throttled
      // internally off Prospect.discoveredAt (same idiom as autoPostToLinkedIn above being called
      // every sweep but internally gated by autoPostIntervalHours) — safe to call unconditionally
      // here. Never sends anything itself; qualified prospects wait for human approval.
      if (freshConfig.prospectingEnabled) {
        try {
          const { discoverAndQualifyProspects } = await import('./prospecting');
          const result = await discoverAndQualifyProspects(userId);
          if (result.discovered > 0) {
            console.log(`[Autopilot] Prospecting: discovered ${result.discovered}, qualified ${result.qualified}.`);
          }
        } catch (e: any) {
          console.log(`[Autopilot] Prospecting skipped: ${e.message || e}`);
        }
      }
    });

    // 8. Daily cap: the next sweep checks sent invites again and sleeps until the next local
    // day. Autopilot stays enabled, so it resumes on its own tomorrow.
    state.currentStatus = sentToday >= inviteCap ? 'SLEEPING' : 'ACTIVE';
  } catch (error) {
    console.error(`[Autopilot Worker] Error during autopilot sweep for user ${userId}:`, error);
    state.currentStatus = 'ACTIVE';
  }
}

// Queue Sweep Trigger (Express facade wrapper)
export async function executeAutopilotSweep(userId: string) {
  const config = await getConfig(userId);
  if (!config.enabled) {
    stopAutopilotLoop(userId);
    return;
  }

  if (!isWithinActiveHours(config, await resolveUserTimezone(userId))) {
    return;
  }

  try {
    // Avoid double-queuing a sweep for this same user if one is already pending/running
    const activeSweeps = await prisma.job.findMany({
      where: {
        type: 'SWEEP',
        status: { in: ['PENDING', 'PROCESSING'] }
      }
    });
    const alreadyQueued = activeSweeps.some(job => {
      try {
        return JSON.parse(job.payload)?.userId === userId;
      } catch {
        return false;
      }
    });

    if (alreadyQueued) {
      console.log(`[Autopilot] Sweep job already queued or running for user ${userId}. Skipping enqueue...`);
      return;
    }

    // Queue a new sweep job
    getRuntimeState(userId).lastRunTime = new Date();
    await queueJob('SWEEP', { userId });
  } catch (error) {
    console.error(`[Autopilot] Failed to queue autopilot sweep for user ${userId}:`, error);
  }
}

// Start this user's independent autopilot daemon loop
export async function startAutopilotLoop(userId: string) {
  const config = await getConfig(userId);
  const state = getRuntimeState(userId);

  if (!config.enabled) {
    state.currentStatus = 'OFF';
    return;
  }

  if (state.intervalId) {
    return; // already running for this user
  }

  console.log(`[Autopilot] Starting background monitor daemon for User: ${userId}...`);
  state.currentStatus = isWithinActiveHours(config, await resolveUserTimezone(userId)) ? 'ACTIVE' : 'SLEEPING';

  // Run initial check after 2 seconds
  setTimeout(() => executeAutopilotSweep(userId), 2000);

  scheduleNextSweep(userId, state);
}

// A plain setInterval(..., 60000) fires at an exactly identical 60.000s cadence forever —
// LinkedIn's own bot-detection specifically looks for that kind of mechanical periodicity in
// page-load timing, independent of how conservative any individual sweep's actions are. Using
// a self-rescheduling setTimeout with +/-20% jitter (48-72s) instead breaks that fixed-interval
// signature while keeping the same ~60s average cadence — same jitter ratio campaignRunner.ts
// already uses for its own per-action delay.
function scheduleNextSweep(userId: string, state: RuntimeState) {
  const baseMs = 60000;
  const jitteredMs = Math.round(baseMs * (0.8 + Math.random() * 0.4));
  state.intervalId = setTimeout(() => {
    executeAutopilotSweep(userId).finally(() => {
      // Loop only continues if the daemon hasn't been stopped in the meantime.
      if (runtimeState.get(userId)?.currentStatus !== 'OFF') {
        scheduleNextSweep(userId, state);
      }
    });
  }, jitteredMs);
}

// Stop this user's autopilot daemon loop
export function stopAutopilotLoop(userId: string) {
  const state = getRuntimeState(userId);
  if (state.intervalId) {
    clearTimeout(state.intervalId);
    state.intervalId = null;
    console.log(`[Autopilot] Stopped background monitor daemon for user ${userId}.`);
  }
  state.currentStatus = 'OFF';
}

// On server boot, resume the loop for every account that had autopilot enabled.
export async function startAllEnabledAutopilotLoops() {
  const enabledConfigs = await prisma.autopilotConfig.findMany({ where: { enabled: true, user: { disabledAt: null } } });
  for (const config of enabledConfigs) {
    startAutopilotLoop(config.userId);
  }
  console.log(`[Autopilot] Resumed ${enabledConfigs.length} autopilot loop(s) on boot.`);
}

// Toggle Autopilot state
export async function toggleAutopilot(
  enabled: boolean,
  userId: string,
  activeHoursStart?: number,
  activeHoursEnd?: number
): Promise<AutopilotStatusResponse> {
  await getConfig(userId); // ensure a row exists
  await prisma.autopilotConfig.update({
    where: { userId },
    data: {
      enabled,
      ...(activeHoursStart !== undefined ? { activeHoursStart } : {}),
      ...(activeHoursEnd !== undefined ? { activeHoursEnd } : {})
    }
  });

  if (enabled) {
    await startAutopilotLoop(userId);
  } else {
    stopAutopilotLoop(userId);
  }

  return await getAutopilotStatus(userId);
}

export interface AutopilotStatusResponse {
  enabled: boolean;
  status: 'ACTIVE' | 'SLEEPING' | 'OFF' | 'SWEEPING';
  activeHoursStart: number;
  activeHoursEnd: number;
  lastRun: string | null;
}

// Query Autopilot Status for one user (dynamic db status resolver)
export async function getAutopilotStatus(userId: string): Promise<AutopilotStatusResponse> {
  const config = await getConfig(userId);
  const state = getRuntimeState(userId);

  if (!config.enabled) {
    return {
      enabled: false,
      status: 'OFF',
      activeHoursStart: config.activeHoursStart,
      activeHoursEnd: config.activeHoursEnd,
      lastRun: state.lastRunTime ? state.lastRunTime.toISOString() : null
    };
  }

  let resolvedStatus: 'ACTIVE' | 'SLEEPING' | 'OFF' | 'SWEEPING' = 'ACTIVE';

  try {
    const activeSweeps = await prisma.job.findMany({
      where: {
        type: 'SWEEP',
        status: { in: ['PENDING', 'PROCESSING'] }
      }
    });
    const isSweeping = activeSweeps.some(job => {
      try {
        return JSON.parse(job.payload)?.userId === userId;
      } catch {
        return false;
      }
    });

    if (isSweeping) {
      resolvedStatus = 'SWEEPING';
    } else if (!isWithinActiveHours(config, await resolveUserTimezone(userId))) {
      resolvedStatus = 'SLEEPING';
    }
  } catch (e) {
    console.error('[Autopilot] Error resolving status from db:', e);
  }

  return {
    enabled: config.enabled,
    status: resolvedStatus,
    activeHoursStart: config.activeHoursStart,
    activeHoursEnd: config.activeHoursEnd,
    lastRun: state.lastRunTime ? state.lastRunTime.toISOString() : null
  };
}

export interface AutoPostStatusResponse {
  autoPostEnabled: boolean;
  autoPostIntervalHours: number;
}

// Toggle Auto-Post feature
export async function toggleAutoPost(enabled: boolean, intervalHours: number = 8, userId: string): Promise<AutoPostStatusResponse> {
  await getConfig(userId);
  const config = await prisma.autopilotConfig.update({
    where: { userId },
    data: { autoPostEnabled: enabled, autoPostIntervalHours: intervalHours }
  });
  console.log(`[Autopilot] Auto-post ${enabled ? 'ENABLED' : 'DISABLED'} for user ${userId} (interval: ${intervalHours}h)`);
  return { autoPostEnabled: config.autoPostEnabled, autoPostIntervalHours: config.autoPostIntervalHours };
}

// Get Auto-Post status
export async function getAutoPostStatus(userId: string): Promise<AutoPostStatusResponse> {
  const config = await getConfig(userId);
  return {
    autoPostEnabled: config.autoPostEnabled,
    autoPostIntervalHours: config.autoPostIntervalHours
  };
}

// Get comment engagement auto-reply rules
export async function getCommentRules(userId: string) {
  const config = await getConfig(userId);
  return {
    autoCommentReplyEnabled: config.autoCommentReplyEnabled,
    commentReplySentimentFilter: config.commentReplySentimentFilter.split(','),
    commentReplyDelayMins: config.commentReplyDelayMins
  };
}

// Update comment engagement auto-reply rules
export async function updateCommentRules(userId: string, rules: { autoCommentReplyEnabled: boolean; commentReplySentimentFilter: string[]; commentReplyDelayMins: number }) {
  await getConfig(userId);
  await prisma.autopilotConfig.update({
    where: { userId },
    data: {
      autoCommentReplyEnabled: rules.autoCommentReplyEnabled,
      commentReplySentimentFilter: rules.commentReplySentimentFilter.join(','),
      commentReplyDelayMins: rules.commentReplyDelayMins
    }
  });
  return getCommentRules(userId);
}

// Get post scheduling limits
export async function getPostingRules(userId: string) {
  const config = await getConfig(userId);
  return {
    postsPerDay: config.postsPerDay,
    postingFrequency: config.postingFrequency,
    allowedWeekDays: config.allowedWeekDays,
    allowedMonthDay: config.allowedMonthDay
  };
}

// Update post scheduling limits
export async function updatePostingRules(userId: string, rules: { postsPerDay: number; postingFrequency: string; allowedWeekDays?: string; allowedMonthDay?: number }) {
  await getConfig(userId);
  await prisma.autopilotConfig.update({
    where: { userId },
    data: {
      postsPerDay: rules.postsPerDay,
      postingFrequency: rules.postingFrequency,
      ...(rules.allowedWeekDays !== undefined ? { allowedWeekDays: rules.allowedWeekDays } : {}),
      ...(rules.allowedMonthDay !== undefined ? { allowedMonthDay: rules.allowedMonthDay } : {})
    }
  });
  return getPostingRules(userId);
}

// Get prospecting (notification-driven lead discovery) configuration
export async function getProspectingConfig(userId: string) {
  const config = await getConfig(userId);
  return {
    prospectingEnabled: config.prospectingEnabled,
    prospectingSourcePostUrl: config.prospectingSourcePostUrl ?? '',
    prospectingDailyLimit: config.prospectingDailyLimit,
    prospectingFollowUpDelayDays: config.prospectingFollowUpDelayDays
  };
}

// Update prospecting configuration
export async function updateProspectingConfig(userId: string, rules: { prospectingEnabled: boolean; prospectingSourcePostUrl?: string; prospectingDailyLimit?: number; prospectingFollowUpDelayDays?: number }) {
  await getConfig(userId);
  await prisma.autopilotConfig.update({
    where: { userId },
    data: {
      prospectingEnabled: rules.prospectingEnabled,
      ...(rules.prospectingSourcePostUrl !== undefined ? { prospectingSourcePostUrl: rules.prospectingSourcePostUrl } : {}),
      ...(rules.prospectingDailyLimit !== undefined ? { prospectingDailyLimit: rules.prospectingDailyLimit } : {}),
      ...(rules.prospectingFollowUpDelayDays !== undefined ? { prospectingFollowUpDelayDays: rules.prospectingFollowUpDelayDays } : {})
    }
  });
  return getProspectingConfig(userId);
}

// Whether publishing is allowed on the given date under the configured frequency plan
export function isPostingDayAllowed(
  postingFrequency: string,
  date: Date = new Date(),
  allowedWeekDays: string = '1,3,5',
  allowedMonthDay: number = 1,
  timezone?: string
): boolean {
  // With a timezone, weekday/day-of-month are those of the account/user's local calendar.
  let weekday = date.getDay();
  let monthDay = date.getDate();
  if (timezone) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'short', day: 'numeric' })
      .formatToParts(date).map(part => [part.type, part.value]));
    weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
    monthDay = Number(parts.day);
  }
  switch (postingFrequency) {
    case 'weekly': {
      const days = allowedWeekDays.split(',').map(d => parseInt(d.trim(), 10)).filter(d => !isNaN(d));
      return days.includes(weekday);
    }
    case 'monthly':
      return monthDay === allowedMonthDay;
    case 'daily':
    default:
      return true;
  }
}

// Get n8n automation configuration
export async function getN8nConfig(userId: string) {
  const config = await getConfig(userId);
  return {
    automationEngine: config.automationEngine as 'LOCAL' | 'N8N',
    n8nPublishPostWebhook: config.n8nPublishPostWebhook ?? '',
    n8nSendConnectionWebhook: config.n8nSendConnectionWebhook ?? '',
    n8nReplyMessageWebhook: config.n8nReplyMessageWebhook ?? '',
    n8nReplyCommentWebhook: config.n8nReplyCommentWebhook ?? '',
    n8nQualifiedLeadWebhook: config.n8nQualifiedLeadWebhook ?? ''
  };
}

// Update n8n automation configuration
export async function updateN8nConfig(userId: string, rules: {
  automationEngine: 'LOCAL' | 'N8N';
  n8nPublishPostWebhook?: string;
  n8nSendConnectionWebhook?: string;
  n8nReplyMessageWebhook?: string;
  n8nReplyCommentWebhook?: string;
  n8nQualifiedLeadWebhook?: string;
}) {
  const webhooks = [rules.n8nPublishPostWebhook, rules.n8nSendConnectionWebhook, rules.n8nReplyMessageWebhook,
    rules.n8nReplyCommentWebhook, rules.n8nQualifiedLeadWebhook];
  for (const webhook of webhooks) validateN8nWebhookUrl(webhook);
  await getConfig(userId);
  await prisma.autopilotConfig.update({
    where: { userId },
    data: {
      automationEngine: rules.automationEngine,
      ...(rules.n8nPublishPostWebhook !== undefined ? { n8nPublishPostWebhook: rules.n8nPublishPostWebhook } : {}),
      ...(rules.n8nSendConnectionWebhook !== undefined ? { n8nSendConnectionWebhook: rules.n8nSendConnectionWebhook } : {}),
      ...(rules.n8nReplyMessageWebhook !== undefined ? { n8nReplyMessageWebhook: rules.n8nReplyMessageWebhook } : {}),
      ...(rules.n8nReplyCommentWebhook !== undefined ? { n8nReplyCommentWebhook: rules.n8nReplyCommentWebhook } : {}),
      ...(rules.n8nQualifiedLeadWebhook !== undefined ? { n8nQualifiedLeadWebhook: rules.n8nQualifiedLeadWebhook } : {})
    }
  });
  return getN8nConfig(userId);
}
