import { Router, Response } from 'express';
import { authenticateToken, AuthenticatedRequest } from './auth';
import * as automationService from '../services/automation';
import * as autopilotService from '../services/autopilot';
import { getCapturedLogs } from '../services/logger';
import { queueJob } from '../queue/queue';
import { userInviteBlocked } from '../services/inviteBudget';
import { normalizeProfileUrl } from '../services/linkedin/healthCheck';
import prisma from '../db';
import { describeProxy, encryptSecret, parseProxyInput } from '../services/accountProxy';

const router = Router();

// Waits for a queued job to leave PENDING/PROCESSING, polling the DB. Used by /launch and
// /close so the HTTP response still feels synchronous even though the actual browser
// action now always executes in the standalone worker process, never here — see the
// LAUNCH_BROWSER/CLOSE_BROWSER comment in queueWorker.ts for why that split exists.
async function waitForJob(jobId: string, timeoutMs: number): Promise<{ status: string; error?: string | null; result?: any }> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const job = await prisma.job.findUnique({ where: { id: jobId } });
    if (job && (job.status === 'COMPLETED' || job.status === 'FAILED')) {
      return { status: job.status, error: job.error, result: job.result ? JSON.parse(job.result) : undefined };
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return { status: 'TIMEOUT' };
}

// Launch headed Chromium browser — queued so the actual puppeteer.launch() call always
// runs inside the standalone worker process (see package.json's "worker" script), not
// here. A browser launched from this route handler would be a descendant of the
// nodemon-supervised server and get killed on every code-save restart.
router.post('/launch', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const job = await queueJob('LAUNCH_BROWSER', { userId: req.userId }, req.userId);
    const outcome = await waitForJob(job.id, 45000);
    if (outcome.status === 'FAILED') {
      return res.status(500).json({ error: outcome.error || 'Failed to launch browser' });
    }
    // A TIMEOUT means the job never left PENDING/PROCESSING within the wait window — almost
    // always because the queue worker process isn't running or isn't picking up jobs, not
    // because the launch itself failed. Previously this fell through to the success response
    // below regardless, silently reporting "Browser launched successfully" (with whatever
    // stale/CLOSED status getBrowserStatus happened to read) even though nothing launched —
    // indistinguishable from the button doing nothing at all.
    if (outcome.status === 'TIMEOUT') {
      return res.status(504).json({ error: 'Timed out waiting for the browser to launch — the automation worker process may not be running.' });
    }
    const status = await automationService.getBrowserStatus(req.userId!);
    return res.json({ message: 'Browser launched successfully', status });
  } catch (error: any) {
    console.error('Launch browser error:', error);
    return res.status(500).json({ error: error.message || 'Failed to launch browser' });
  }
});

// Close Chromium browser — same worker-only reasoning as /launch above.
router.post('/close', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const job = await queueJob('CLOSE_BROWSER', { userId: req.userId }, req.userId);
    const outcome = await waitForJob(job.id, 15000);
    if (outcome.status === 'FAILED') {
      return res.status(500).json({ error: outcome.error || 'Failed to close browser' });
    }
    if (outcome.status === 'TIMEOUT') {
      return res.status(504).json({ error: 'Timed out waiting for the browser to close — the automation worker process may not be running.' });
    }
    return res.json({ message: 'Browser closed successfully' });
  } catch (error: any) {
    console.error('Close browser error:', error);
    return res.status(500).json({ error: error.message || 'Failed to close browser' });
  }
});

// Get browser status
router.get('/status', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const status = await automationService.getBrowserStatus(req.userId!);
    return res.json(status);
  } catch (error: any) {
    console.error('Get browser status error:', error);
    return res.status(500).json({ error: error.message || 'Failed to fetch status' });
  }
});


// "Sign out and forget this LinkedIn account": closes the browser, deletes its saved profile
// (cookies and storage) and pauses running campaigns. The next browser start is signed out,
// ready for the same or a different LinkedIn account.
router.post('/reset-session', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const job = await queueJob('RESET_LINKEDIN_SESSION', { userId: req.userId }, req.userId);
    const outcome = await waitForJob(job.id, 90_000);
    if (outcome.status === 'FAILED') return res.status(500).json({ error: outcome.error || 'Could not clear the LinkedIn session.' });
    if (outcome.status === 'TIMEOUT') return res.status(504).json({ error: 'Still working: the automation worker is busy (maybe finishing a send). Try again in a minute.' });
    const paused = Number(outcome.result?.pausedCampaigns) || 0;
    return res.json({
      message: 'Signed out. The saved LinkedIn session was deleted.' + (paused ? ` ${paused} running campaign${paused === 1 ? ' was' : 's were'} paused.` : ''),
      pausedCampaigns: paused
    });
  } catch (error: any) {
    console.error('Reset LinkedIn session error:', error);
    return res.status(500).json({ error: error.message || 'Could not clear the LinkedIn session.' });
  }
});

async function ownAccount(userId: string) {
  const accountId = await automationService.resolveAccountId(userId);
  return prisma.linkedInAccount.findUniqueOrThrow({ where: { id: accountId }, select: { id: true, proxyServer: true, proxyUsername: true, proxySecret: true } });
}

// Proxy for this user's LinkedIn browser. The password is write-only.
router.get('/proxy', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    return res.json(describeProxy(await ownAccount(req.userId!)));
  } catch (error: any) {
    console.error('Get proxy error:', error);
    return res.status(500).json({ error: 'Could not load proxy settings.' });
  }
});

router.put('/proxy', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = parseProxyInput(req.body);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  try {
    const account = await ownAccount(req.userId!);
    // Leaving the password empty while keeping the same server and username keeps the saved one.
    const keepSecret = parsed.password === undefined || (parsed.password === '' && account.proxyServer === parsed.server && (account.proxyUsername || '') === parsed.username);
    const proxySecret = keepSecret ? account.proxySecret : (parsed.password ? encryptSecret(parsed.password, account.id) : null);
    const updated = await prisma.linkedInAccount.update({
      where: { id: account.id },
      data: { proxyServer: parsed.server, proxyUsername: parsed.username || null, proxySecret },
      select: { id: true, proxyServer: true, proxyUsername: true, proxySecret: true }
    });
    const status = await automationService.getBrowserStatus(req.userId!).catch(() => null);
    return res.json({ ...describeProxy(updated), restartNeeded: status?.status === 'RUNNING' });
  } catch (error: any) {
    console.error('Save proxy error:', error);
    return res.status(500).json({ error: 'Could not save the proxy.' });
  }
});

router.delete('/proxy', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const account = await ownAccount(req.userId!);
    const updated = await prisma.linkedInAccount.update({
      where: { id: account.id },
      data: { proxyServer: null, proxyUsername: null, proxySecret: null },
      select: { id: true, proxyServer: true, proxyUsername: true, proxySecret: true }
    });
    const status = await automationService.getBrowserStatus(req.userId!).catch(() => null);
    return res.json({ ...describeProxy(updated), restartNeeded: status?.status === 'RUNNING' });
  } catch (error: any) {
    console.error('Remove proxy error:', error);
    return res.status(500).json({ error: 'Could not remove the proxy.' });
  }
});

/** True only for https://www.linkedin.com/messaging/thread/<id>[/...] URLs. */
export function isLinkedinMessagingThreadUrl(value: string | null | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === 'https:' && (host === 'www.linkedin.com' || host === 'linkedin.com') &&
      !url.username && !url.password && !url.port &&
      /^\/messaging\/thread\/[^/]+(\/.*)?$/.test(url.pathname);
  } catch {
    return false;
  }
}

// Statuses that mean the message is queued, being sent, or already delivered. A send request is
// accepted only by atomically moving the draft out of every other status into APPROVED, so a
// double click (or two tabs) can queue at most one job.
// REVIEW_REQUIRED: Send was clicked but LinkedIn never confirmed it — the invite may exist, so
// it must be resolved by a person (PATCH to SENT or FAILED), never re-sent from here.
const CONNECT_LOCKED = ['APPROVED', 'PROCESSING', 'SENT', 'ACCEPTED', 'REVIEW_REQUIRED'];
const REPLY_LOCKED = ['APPROVED', 'PROCESSING', 'REPLIED'];

// Auto-send connection invite for a specific draft ID (queued)
// LinkedIn health check: a read-only browser job that reports which LinkedIn pages and buttons
// the automation can still find. Never sends anything.
router.post('/health-check', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const profileUrl = typeof req.body?.profileUrl === 'string' ? req.body.profileUrl.trim().slice(0, 300) : '';
    if (profileUrl && !normalizeProfileUrl(profileUrl)) {
      return res.status(400).json({ error: 'Use a LinkedIn profile link like https://www.linkedin.com/in/name/' });
    }
    const open = await prisma.job.findFirst({
      where: { type: 'LINKEDIN_HEALTH_CHECK', status: { in: ['PENDING', 'PROCESSING'] }, userId: req.userId },
      select: { id: true },
    });
    if (open) return res.json({ jobId: open.id, alreadyRunning: true });
    const job = await queueJob('LINKEDIN_HEALTH_CHECK', { userId: req.userId, profileUrl: profileUrl || null }, req.userId);
    return res.json({ jobId: job.id });
  } catch (error: any) {
    console.error('Health check queue error:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Could not start the health check.' });
  }
});

/** The most recent finished health check, so the report survives a page reload. */
router.get('/health-check/latest', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const job = await prisma.job.findFirst({
      where: { type: 'LINKEDIN_HEALTH_CHECK', userId: req.userId, status: { in: ['COMPLETED', 'FAILED'] } },
      orderBy: { updatedAt: 'desc' },
      select: { status: true, result: true, error: true, updatedAt: true },
    });
    if (!job) return res.json({ report: null });
    let report = null;
    try { report = job.result ? JSON.parse(job.result) : null; } catch { report = null; }
    return res.json({ report, failed: job.status === 'FAILED' ? (job.error || 'The check could not finish.') : null, finishedAt: job.updatedAt });
  } catch (error: any) {
    return res.status(500).json({ error: 'Could not load the last health check.' });
  }
});

router.post('/send-connect/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const { message } = req.body;

  try {
    const draft = await prisma.connectionRequest.findUnique({
      where: { id }
    });

    if (!draft) {
      return res.status(404).json({ error: 'Connection request draft not found' });
    }

    if (draft.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized to send this connection draft' });
    }

    if (CONNECT_LOCKED.includes(draft.status)) {
      return res.status(409).json({ error: `This connection request is already ${draft.status.toLowerCase()} — refusing to send it again.` });
    }

    const budgetBlocked = await userInviteBlocked(req.userId!);
    if (budgetBlocked) {
      return res.status(429).json({ error: budgetBlocked });
    }

    const finalMessage = message !== undefined ? message : draft.message;
    const claimed = await prisma.connectionRequest.updateMany({
      where: { id, userId: req.userId, status: { notIn: CONNECT_LOCKED } },
      data: { status: 'APPROVED', ...(message !== undefined ? { message } : {}) }
    });
    if (claimed.count !== 1) {
      return res.status(409).json({ error: 'This connection request is already queued or sent — refusing to send it again.' });
    }

    let job;
    try {
      job = await queueJob('SEND_CONNECT', {
        draftId: id,
        name: draft.name,
        message: finalMessage
      }, draft.userId);
    } catch (queueError) {
      await prisma.connectionRequest.updateMany({ where: { id, status: 'APPROVED' }, data: { status: draft.status } }).catch(() => {});
      throw queueError;
    }

    const updatedDraft = await prisma.connectionRequest.findUnique({ where: { id } });

    return res.json({ message: `Queued connection request to ${draft.name}`, jobId: job.id, draft: updatedDraft });
  } catch (error: any) {
    console.error('Queue connection invite error:', error);
    return res.status(500).json({ error: error.message || 'Failed to queue connection request' });
  }
});

// Auto-send inbox message reply draft (queued)
router.post('/send-reply/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const { replyText } = req.body;
  try {
    const draft = await prisma.suggestedReply.findUnique({
      where: { id }
    });

    if (!draft) {
      return res.status(404).json({ error: 'Suggested reply draft not found' });
    }

    if (draft.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized to send this reply draft' });
    }

    if (REPLY_LOCKED.includes(draft.status)) {
      return res.status(409).json({ error: `This reply is already ${draft.status.toLowerCase()} — refusing to send it again.` });
    }

    // The worker opens draft.linkedinUrl and types into the chat box it finds there. Older
    // extension drafts saved page URLs such as /feed/, where that box belongs to whichever
    // conversation happens to be open — a wrong-recipient risk. Only exact threads are sendable.
    if (!isLinkedinMessagingThreadUrl(draft.linkedinUrl)) {
      return res.status(409).json({ error: 'This draft is not linked to a specific LinkedIn conversation, so it cannot be sent automatically. Open the conversation on LinkedIn and reply there.' });
    }

    const finalReplyText = replyText !== undefined ? replyText : draft.suggestedText;
    const claimed = await prisma.suggestedReply.updateMany({
      where: { id, userId: req.userId, status: { notIn: REPLY_LOCKED } },
      data: { status: 'APPROVED', ...(replyText !== undefined ? { suggestedText: replyText } : {}) }
    });
    if (claimed.count !== 1) {
      return res.status(409).json({ error: 'This reply is already queued or sent — refusing to send it again.' });
    }

    let job;
    try {
      job = await queueJob('SEND_REPLY', {
        draftId: id,
        replyText: finalReplyText
      }, draft.userId);
    } catch (queueError) {
      await prisma.suggestedReply.updateMany({ where: { id, status: 'APPROVED' }, data: { status: draft.status } }).catch(() => {});
      throw queueError;
    }

    const updatedDraft = await prisma.suggestedReply.findUnique({ where: { id } });

    return res.json({ message: `Queued message reply to ${draft.senderName}`, jobId: job.id, draft: updatedDraft });
  } catch (error: any) {
    console.error('Queue message reply error:', error);
    return res.status(500).json({ error: error.message || 'Failed to queue message reply' });
  }
});

// Auto-send comment reply draft (queued)
router.post('/send-comment-reply/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const { replyText } = req.body;
  try {
    const draft = await prisma.commentSuggestion.findUnique({
      where: { id }
    });

    if (!draft) {
      return res.status(404).json({ error: 'Comment suggestion draft not found' });
    }

    if (draft.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized to send this comment reply draft' });
    }

    if (REPLY_LOCKED.includes(draft.status)) {
      return res.status(409).json({ error: `This comment reply is already ${draft.status.toLowerCase()} — refusing to send it again.` });
    }

    const finalReplyText = replyText !== undefined ? replyText : draft.suggestedReply;
    const claimed = await prisma.commentSuggestion.updateMany({
      where: { id, userId: req.userId, status: { notIn: REPLY_LOCKED } },
      data: { status: 'APPROVED', ...(replyText !== undefined ? { suggestedReply: replyText } : {}) }
    });
    if (claimed.count !== 1) {
      return res.status(409).json({ error: 'This comment reply is already queued or sent — refusing to send it again.' });
    }

    let job;
    try {
      job = await queueJob(draft.kind === 'OUTBOUND' ? 'SEND_OUTBOUND_COMMENT' : 'SEND_COMMENT_REPLY', {
        draftId: id,
        replyText: finalReplyText
      }, draft.userId);
    } catch (queueError) {
      await prisma.commentSuggestion.updateMany({ where: { id, status: 'APPROVED' }, data: { status: draft.status } }).catch(() => {});
      throw queueError;
    }

    const updatedDraft = await prisma.commentSuggestion.findUnique({ where: { id } });

    return res.json({ message: `Queued comment reply for ${draft.commenterName}`, jobId: job.id, draft: updatedDraft });
  } catch (error: any) {
    console.error('Queue comment reply error:', error);
    return res.status(500).json({ error: error.message || 'Failed to queue comment reply' });
  }
});

// Auto-reply to active message thread — queued so the actual browser interaction always runs
// in the worker process, same reasoning as /launch and /close above. This used to call
// automationService.replyActiveChat directly from here, which (like the campaign runner before
// its own fix) could never actually reach the worker's browser and would silently launch a
// second, competing Chromium instance against the same account's profile.
router.post('/reply-active', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const force = req.body.force !== undefined ? !!req.body.force : false;
    const job = await queueJob('REPLY_ACTIVE_CHAT', { userId: req.userId, force }, req.userId);
    const outcome = await waitForJob(job.id, 60000);
    if (outcome.status === 'FAILED') {
      return res.status(500).json({ error: outcome.error || 'Failed to auto-reply to active chat', errorCode: automationService.classifyAutomationError(new Error(outcome.error || '')) });
    }
    if (outcome.status === 'TIMEOUT') {
      return res.status(504).json({ error: 'Timed out waiting for the active-chat reply to complete' });
    }
    return res.json({ message: 'Reply sent successfully', result: outcome.result });
  } catch (error: any) {
    console.error('Active chat auto-reply error:', error);
    return res.status(500).json({ error: error.message || 'Failed to auto-reply to active chat', errorCode: automationService.classifyAutomationError(error) });
  }
});

// Auto-reply to all unread chats — same queued-via-worker reasoning as /reply-active above.
router.post('/reply-all', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const job = await queueJob('REPLY_ALL_UNREAD', { userId: req.userId }, req.userId);
    const outcome = await waitForJob(job.id, 120000);
    if (outcome.status === 'FAILED') {
      return res.status(500).json({ error: outcome.error || 'Failed to auto-reply to unread chats', errorCode: automationService.classifyAutomationError(new Error(outcome.error || '')) });
    }
    if (outcome.status === 'TIMEOUT') {
      return res.status(504).json({ error: 'Timed out waiting for the unread-chats sweep to complete' });
    }
    return res.json({ message: 'Completed unread messages processing', result: outcome.result });
  } catch (error: any) {
    console.error('Unread chats auto-reply error:', error);
    return res.status(500).json({ error: error.message || 'Failed to auto-reply to unread chats', errorCode: automationService.classifyAutomationError(error) });
  }
});

// Get Autopilot Daemon Status
router.get('/autopilot/status', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const status = await autopilotService.getAutopilotStatus(req.userId!);
    return res.json(status);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to fetch autopilot status' });
  }
});

// Toggle Autopilot Daemon ON/OFF or Update Config
router.post('/autopilot/toggle', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { enabled, activeHoursStart, activeHoursEnd } = req.body;
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: 'enabled must be true or false.' });
  }
  const isHour = (v: unknown) => v === undefined || (Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 24);
  if (!isHour(activeHoursStart) || !isHour(activeHoursEnd)) {
    return res.status(400).json({ error: 'Active hours must be whole hours between 0 and 24.' });
  }
  if (activeHoursStart !== undefined && activeHoursEnd !== undefined && Number(activeHoursStart) === Number(activeHoursEnd)) {
    return res.status(400).json({ error: 'Start and end hours cannot be the same.' });
  }
  try {
    const status = await autopilotService.toggleAutopilot(
      enabled,
      req.userId!,
      activeHoursStart !== undefined ? Number(activeHoursStart) : undefined,
      activeHoursEnd !== undefined ? Number(activeHoursEnd) : undefined
    );
    return res.json({ message: `Autopilot configuration updated`, status });
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to toggle autopilot' });
  }
});

// Get captured server logs — scoped to this user's own account. The buffer itself is
// process-wide (it's a raw console.log/warn/error interceptor, see logger.ts), so this
// filters to lines that actually mention this user's own userId or LinkedIn account id
// rather than returning every user's log output verbatim.
router.get('/logs', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const accountId = await automationService.resolveAccountId(req.userId!);
    const ownLogs = getCapturedLogs().filter(
      (entry) => entry.message.includes(req.userId!) || entry.message.includes(accountId)
    );
    return res.json(ownLogs);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to retrieve logs' });
  }
});

// Get database jobs queue list
router.get('/jobs', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const jobs = await prisma.job.findMany({
      where: { userId: req.userId },
      orderBy: { createdAt: 'desc' },
      take: 50
    });
    return res.json(jobs);
  } catch (error: any) {
    console.error('Fetch jobs queue error:', error);
    return res.status(500).json({ error: error.message || 'Failed to fetch jobs' });
  }
});

// Toggle Auto-Post feature ON/OFF and set interval
router.post('/autopilot/autopost/toggle', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { enabled, intervalHours } = req.body;
  const hours = intervalHours === undefined ? 8 : Number(intervalHours);
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) {
    return res.status(400).json({ error: 'Posting interval must be between 1 and 168 hours.' });
  }
  try {
    const status = await autopilotService.toggleAutoPost(!!enabled, hours, req.userId!);
    return res.json({ message: `Auto-post ${enabled ? 'enabled' : 'disabled'}`, status });
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to toggle auto-post' });
  }
});

// Get Auto-Post status
router.get('/autopilot/autopost/status', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const status = await autopilotService.getAutoPostStatus(req.userId!);
    return res.json(status);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to get auto-post status' });
  }
});

export default router;
