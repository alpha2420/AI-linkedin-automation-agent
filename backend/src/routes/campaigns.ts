import { clampWarmUpWaitHours } from '../services/linkedin/engagement';
import { Router, Response } from 'express';
import { authenticateToken, AuthenticatedRequest } from './auth';
import prisma from '../db';
import { accountCampaignScope, accountSendBudget, addCampaignLog, broadcastCampaignUpdates, campaignDeletionBlocker, countCampaignSendsToday, getCampaignLogs } from '../services/campaignRunner';
import { isValidCampaignTransition, type CampaignState } from '../services/stateMachine';
import { callGemini } from '../services/ai/client';
import { FREE_NOTE_LIMIT, fitNoteToLimit } from '../services/linkedin/outreachSafety';
import { retryProspect } from '../services/queueManager';
import { normalizeLinkedinProfileUrl, profileUrlKey } from '../services/linkedinProfileUrl';
import { isWithinCampaignSchedule, validateCampaignSchedule } from '../services/campaignSchedule';
import { classifyWorkerHealth } from '../services/operationsHealth';
import { reconcileInvitation, type InvitationDecision } from '../services/invitationReconciliation';

const router = Router();

// The wizard UI hints "safe daily limits for connections are 10-25" and offers a randomDelay
// slider down to 10s, but neither bound was ever enforced server-side — any direct API caller
// (the n8n/Bearer-token integration, a scripted request, or just editing the client payload)
// could set dailyLimit into the hundreds or randomDelay down to a couple seconds, which is
// exactly the kind of bulk/rapid-fire pattern LinkedIn's anti-bot detection flags. Clamping
// here makes the "safe" range a real guarantee rather than UI-only advice.
const MIN_DAILY_LIMIT = 1;
const MAX_DAILY_LIMIT = 25;
const MIN_RANDOM_DELAY_SECONDS = 45;
const MAX_RANDOM_DELAY_SECONDS = 900;
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

// Create new campaign
router.post('/', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const {
    name,
    dailyLimit,
    workingDays,
    workingHours,
    randomDelay,
    timezone,
    maxPending,
    messageOption,
    messageTemplate,
    followUpEnabled,
    followUpDelayDays,
    followUpOption,
    followUpTemplate,
    warmUpEnabled,
    warmUpWaitHours,
    prospects
  } = req.body;

  if (typeof name !== 'string' || !name.trim() || name.length > 160 || !Array.isArray(prospects) || prospects.length === 0) {
    return res.status(400).json({ error: 'Campaign name and at least one prospect are required' });
  }
  if (prospects.length > 5000) return res.status(400).json({ error: 'A campaign can include at most 5000 prospects.' });

  const schedule = {
    workingDays: workingDays || 'Mon,Tue,Wed,Thu,Fri',
    workingHours: workingHours || '09:00-17:00',
    timezone: timezone || 'UTC'
  };
  const scheduleError = validateCampaignSchedule(schedule);
  if (scheduleError) return res.status(400).json({ error: scheduleError });

  // The wizard already validates linkedinUrl client-side, but its UI lets a user manually
  // re-select rows it flagged as invalid/missing — this is the actual backstop. A prospect
  // with no real profile URL can't be sent an invite at all, so it's dropped here rather
  // than reaching the executor and failing there instead.
  // Duplicates are detected on a case/encoding-insensitive key, within this file and against
  // people already queued, invited, or connected by another campaign on the same LinkedIn
  // account — two campaigns targeting one person would waste budget and double follow-ups.
  let alreadyTargeted: Set<string>;
  try {
    const existing = await prisma.campaignProspect.findMany({
      where: {
        status: { in: ['PENDING', 'PROCESSING', 'INVITED', 'ACCEPTED', 'REVIEW_REQUIRED'] },
        campaign: await accountCampaignScope({ accountId: null, userId: req.userId! })
      },
      select: { linkedinUrl: true }
    });
    alreadyTargeted = new Set(existing.map(row => profileUrlKey(row.linkedinUrl)).filter((key): key is string => !!key));
  } catch (error: any) {
    console.error('Create campaign duplicate check error:', error);
    return res.status(500).json({ error: 'Failed to check for duplicate prospects' });
  }
  const seenUrls = new Set<string>();
  let crossCampaignDuplicates = 0;
  const validProspects = prospects.flatMap((p: any) => {
    const linkedinUrl = normalizeLinkedinProfileUrl(p?.linkedinUrl);
    const key = linkedinUrl && profileUrlKey(linkedinUrl);
    if (!linkedinUrl || !key || seenUrls.has(key)) return [];
    seenUrls.add(key);
    if (alreadyTargeted.has(key)) {
      crossCampaignDuplicates++;
      return [];
    }
    return [{ ...p, linkedinUrl }];
  });
  const skippedCount = prospects.length - validProspects.length;

  if (validProspects.length === 0) {
    return res.status(400).json({ error: crossCampaignDuplicates
      ? 'Every supplied profile is already in another active campaign on this LinkedIn account.'
      : 'No valid LinkedIn member profile URLs were supplied (expected https://www.linkedin.com/in/name/).' });
  }

  try {
    const campaign = await prisma.$transaction(async tx => {
      const created = await tx.campaign.create({
        data: {
          userId: req.userId!,
          name: name.trim(),
          dailyLimit: clamp(Number(dailyLimit) || 15, MIN_DAILY_LIMIT, MAX_DAILY_LIMIT),
          workingDays: schedule.workingDays,
          workingHours: schedule.workingHours,
          randomDelay: clamp(Number(randomDelay) || 60, MIN_RANDOM_DELAY_SECONDS, MAX_RANDOM_DELAY_SECONDS),
          timezone: schedule.timezone,
          maxPending: clamp(Number(maxPending) || 100, 1, 1000),
          messageOption: messageOption || 'NONE',
          messageTemplate: messageTemplate || null,
          followUpEnabled: !!followUpEnabled,
          followUpDelayDays: Number(followUpDelayDays) || 3,
          followUpOption: followUpOption || 'NONE',
          followUpTemplate: followUpTemplate || null,
          warmUpEnabled: !!warmUpEnabled,
          warmUpWaitHours: clampWarmUpWaitHours(warmUpWaitHours),
          status: 'PAUSED'
        }
      });
      await tx.campaignProspect.createMany({
        data: validProspects.map((p: any) => ({
          campaignId: created.id,
          linkedinUrl: p.linkedinUrl,
          firstName: p.firstName || null,
          lastName: p.lastName || null,
          company: p.company || null,
          jobTitle: p.jobTitle || null,
          email: p.email || null,
          location: p.location || null,
          customFields: p.customFields ? JSON.stringify(p.customFields) : null,
          status: 'PENDING'
        }))
      });
      return created;
    }, { timeout: 30_000 });

    addCampaignLog(
      campaign.id,
      `Campaign created with ${validProspects.length} prospects.` +
        (skippedCount > 0 ? ` Skipped ${skippedCount} invalid or duplicate LinkedIn profile URL(s)` +
          (crossCampaignDuplicates ? ` (${crossCampaignDuplicates} already in another campaign on this account).` : '.') : '')
    );

    return res.status(201).json({ ...campaign, skippedCount, crossCampaignDuplicates });
  } catch (error: any) {
    console.error('Create campaign error:', error);
    return res.status(500).json({ error: error.message || 'Failed to create campaign' });
  }
});

// List all campaigns
router.get('/', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const campaigns = await prisma.campaign.findMany({
      where: { userId: req.userId },
      include: {
        prospects: { select: { status: true, sentAt: true, followUpSentAt: true } },
        linkedInAccount: { select: { name: true } }
      },
      orderBy: { createdAt: 'desc' }
    });

    const result = campaigns.map(c => {
      const count = (...statuses: string[]) => c.prospects.filter(p => statuses.includes(p.status)).length;
      const lastSent = c.prospects.reduce<Date | null>((latest, p) => (p.sentAt && (!latest || p.sentAt > latest) ? p.sentAt : latest), null);
      return {
        id: c.id,
        name: c.name,
        status: c.status,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        totalProspects: c.prospects.length,
        // `sent` stays "invited, waiting for an answer" for older clients.
        sent: count('INVITED'),
        accepted: count('ACCEPTED'),
        ignored: count('IGNORED'),
        failed: count('FAILED'),
        reviewRequired: count('REVIEW_REQUIRED'),
        pending: count('PENDING', 'PROCESSING'),
        skipped: count('SKIPPED', 'BLOCKED', 'CONNECTED'),
        followUpsSent: c.prospects.filter(p => p.followUpSentAt).length,
        lastSentAt: lastSent,
        dailyLimit: c.dailyLimit,
        workingDays: c.workingDays,
        followUpEnabled: c.followUpEnabled,
        messageOption: c.messageOption,
        accountName: c.linkedInAccount?.name ?? null
      };
    });

    return res.json(result);
  } catch (error: any) {
    console.error('List campaigns error:', error);
    return res.status(500).json({ error: error.message || 'Failed to fetch campaigns' });
  }
});

// Get campaign detail & real-time updates
router.get('/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;

  try {
    const campaign = await prisma.campaign.findUnique({
      where: { id },
      include: {
        prospects: true
      }
    });

    if (!campaign) {
      return res.status(404).json({ error: 'Campaign not found' });
    }

    if (campaign.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized to view this campaign' });
    }

    const total = campaign.prospects.length;
    const sent = campaign.prospects.filter(p => p.status === 'INVITED').length;
    const accepted = campaign.prospects.filter(p => p.status === 'ACCEPTED').length;
    const ignored = campaign.prospects.filter(p => p.status === 'IGNORED').length;
    const failed = campaign.prospects.filter(p => p.status === 'FAILED').length;
    const reviewRequired = campaign.prospects.filter(p => p.status === 'REVIEW_REQUIRED').length;
    const pending = campaign.prospects.filter(p => p.status === 'PENDING' || p.status === 'PROCESSING').length;

    // FAILED attempts never became invitations, so they are not in the denominator.
    const totalOutbound = sent + accepted + ignored;
    const successRate = totalOutbound > 0 ? Math.round((accepted / totalOutbound) * 100) : 0;
    
    // Estimate completion date
    const dailyRate = campaign.dailyLimit || 15;
    const remaining = pending;
    const daysEstimated = Math.ceil(remaining / dailyRate);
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
      daysEstimated,
      estimatedCompletion: reviewRequired > 0 ? 'Review required' : remaining > 0 ? estCompletionDate.toLocaleDateString() : 'Completed'
    };

    const logs = getCampaignLogs(campaign.id);
    const [workerHeartbeat, outstandingInvites] = await Promise.all([
      prisma.workerHeartbeat.findUnique({ where: { id: 'queue-worker' } }),
      prisma.campaignProspect.count({ where: { campaignId: campaign.id, status: 'INVITED' } })
    ]);
    const scheduleError = validateCampaignSchedule(campaign);
    let sentToday: number | null = null;
    let accountBudget: Awaited<ReturnType<typeof accountSendBudget>> = null;
    let budgetError: string | null = null;
    if (!scheduleError) sentToday = await countCampaignSendsToday(campaign.id, campaign.timezone);
    try {
      accountBudget = await accountSendBudget(campaign);
    } catch {
      budgetError = 'The LinkedIn account sending settings need correction.';
    }
    const workerHealth = classifyWorkerHealth(workerHeartbeat?.updatedAt);
    const scheduleOpen = isWithinCampaignSchedule(campaign);
    const waitReason = campaign.status === 'COMPLETED' ? 'All invitation attempts are finished.'
      : campaign.status === 'CANCELLED' ? 'Campaign was cancelled.'
      : reviewRequired > 0 ? 'Review unconfirmed invitations before resuming.'
      : accountBudget && accountBudget.reviewRequired > 0 ? 'Another campaign on this account has an unconfirmed invitation.'
      : campaign.accountId && accountBudget?.accountStatus !== 'CONNECTED' ? 'LinkedIn sign-in needs confirmation for this managed account.'
      : (scheduleError || budgetError) ? (scheduleError || budgetError)!
      : workerHealth !== 'HEALTHY' ? 'The campaign worker is offline or stale.'
      : campaign.status === 'PAUSED' ? 'Campaign paused. Check the timeline before resuming.'
      : !scheduleOpen ? `Outside working hours (${campaign.workingHours} ${campaign.timezone}).`
      : sentToday !== null && sentToday >= campaign.dailyLimit ? `Campaign daily limit reached (${sentToday}/${campaign.dailyLimit}).`
      : accountBudget && accountBudget.weeklyFull ? `Weekly safety limit reached (${accountBudget.week}/${accountBudget.weeklyLimit} invites in 7 days). Resumes automatically.`
      : accountBudget && accountBudget.count >= accountBudget.limit ? `LinkedIn account daily limit reached (${accountBudget.count}/${accountBudget.limit}).${accountBudget.slowedBecause ? ` ${accountBudget.slowedBecause}` : ''}`
      : outstandingInvites >= campaign.maxPending ? `Outstanding invitations reached ${outstandingInvites}/${campaign.maxPending}.`
      : campaign.status === 'WAITING' ? 'Waiting for the next allowed send window.'
      : campaign.status === 'RUNNING' && pending > 0 ? 'Ready for the next prospect.'
      : 'No prospects remain in the send queue.';

    return res.json({
      campaign: {
        id: campaign.id,
        name: campaign.name,
        status: campaign.status,
        dailyLimit: campaign.dailyLimit,
        workingDays: campaign.workingDays,
        workingHours: campaign.workingHours,
        randomDelay: campaign.randomDelay,
        timezone: campaign.timezone,
        messageOption: campaign.messageOption,
        messageTemplate: campaign.messageTemplate,
        followUpEnabled: campaign.followUpEnabled,
        warmUpEnabled: campaign.warmUpEnabled,
        warmUpWaitHours: campaign.warmUpWaitHours,
        createdAt: campaign.createdAt
      },
      prospects: campaign.prospects,
      metrics,
      runtime: {
        workerHealth,
        scheduleOpen,
        sentToday,
        campaignLimit: campaign.dailyLimit,
        accountSentToday: accountBudget?.count ?? null,
        accountLimit: accountBudget?.limit ?? null,
        accountStatus: accountBudget?.accountStatus ?? null,
        accountWeek: accountBudget?.week ?? null,
        weeklyLimit: accountBudget?.weeklyLimit ?? null,
        slowedBecause: accountBudget?.slowedBecause ?? null,
        outstandingInvites,
        maxPending: campaign.maxPending,
        waitReason
      },
      logs
    });
  } catch (error: any) {
    console.error('Get campaign error:', error);
    return res.status(500).json({ error: error.message || 'Failed to fetch campaign' });
  }
});

// Turn warm-up (profile visit + like before the invite) on or off for a campaign.
router.patch('/:id/warm-up', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const campaign = await prisma.campaign.findUnique({ where: { id: req.params.id }, select: { userId: true } });
    if (!campaign || campaign.userId !== req.userId) return res.status(404).json({ error: 'Campaign not found' });
    const updated = await prisma.campaign.update({
      where: { id: req.params.id },
      data: { warmUpEnabled: !!req.body?.enabled, warmUpWaitHours: clampWarmUpWaitHours(req.body?.waitHours) },
      select: { warmUpEnabled: true, warmUpWaitHours: true }
    });
    return res.json(updated);
  } catch (error: any) {
    console.error('Campaign warm-up update error:', error?.message || error);
    return res.status(500).json({ error: 'Could not save the warm-up setting.' });
  }
});

// Update campaign status (START / PAUSE)
router.patch('/:id/status', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const { status } = req.body; // RUNNING or PAUSED

  if (!status || !['RUNNING', 'PAUSED'].includes(status)) {
    return res.status(400).json({ error: 'Valid status (RUNNING or PAUSED) is required' });
  }

  try {
    const campaign = await prisma.campaign.findUnique({
      where: { id },
      include: { linkedInAccount: { select: { companyWorkspaceActive: true, status: true } } }
    });

    if (!campaign) {
      return res.status(404).json({ error: 'Campaign not found' });
    }

    if (campaign.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }
    if (!isValidCampaignTransition(campaign.status as CampaignState, status)) {
      return res.status(409).json({ error: `A ${campaign.status.toLowerCase()} campaign cannot be changed to ${status.toLowerCase()}.` });
    }
    if (status === 'RUNNING' && await prisma.campaignProspect.count({ where: { campaignId: id, status: 'REVIEW_REQUIRED' } }) > 0) {
      return res.status(409).json({ error: 'Review the unconfirmed invitations in this campaign before resuming.' });
    }
    if (status === 'RUNNING' && (await accountSendBudget(campaign))?.reviewRequired) {
      return res.status(409).json({ error: 'Another campaign on this LinkedIn account has an unconfirmed invitation. Review it before resuming.' });
    }
    const userCompanyWorkspaceActive = status === 'RUNNING' && await prisma.linkedInAccount.findFirst({
      where: { userId: campaign.userId, companyWorkspaceActive: true },
      select: { id: true }
    });
    if (userCompanyWorkspaceActive) {
      return res.status(409).json({ error: 'End the active Company Page workspace before starting a campaign.' });
    }
    if (status === 'RUNNING' && campaign.linkedInAccount?.companyWorkspaceActive) {
      return res.status(409).json({ error: 'End the Company Page workspace before starting this campaign.' });
    }
    if (status === 'RUNNING' && campaign.accountId && campaign.linkedInAccount?.status !== 'CONNECTED') {
      return res.status(409).json({ error: 'Confirm that this managed LinkedIn account is signed in before starting this campaign.' });
    }

    const result = status === 'RUNNING'
      ? await prisma.campaign.updateMany({
        // status guard: the campaign must still be in the state the transition was validated from.
        where: { id, status: campaign.status, user: { linkedInAccounts: { none: { companyWorkspaceActive: true } } }, OR: [{ accountId: null }, { linkedInAccount: { is: { companyWorkspaceActive: false, status: 'CONNECTED' } } }] },
        data: { status }
      })
      : await prisma.campaign.updateMany({ where: { id, status: { in: ['RUNNING', 'WAITING', 'PAUSED'] } }, data: { status } });
    if (result.count === 0) {
      return res.status(409).json({ error: status === 'RUNNING'
        ? 'Confirm account sign-in and end Company Page mode before starting this campaign.'
        : 'Campaign state changed. Refresh before retrying.' });
    }
    const updated = await prisma.campaign.findUniqueOrThrow({ where: { id } });

    addCampaignLog(id, `Campaign status changed to: ${status}`);

    return res.json(updated);
  } catch (error: any) {
    console.error('Update campaign status error:', error);
    return res.status(500).json({ error: error.message || 'Failed to update campaign status' });
  }
});

// AI Personalization message preview
router.post('/personalize-preview', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { firstName, lastName, company, jobTitle, location } = req.body;
  const fullName = `${firstName || ''} ${lastName || ''}`.trim() || 'LinkedIn Professional';

  try {
    const userMemory = await prisma.aIMemory.findUnique({
      where: { userId: req.userId }
    });

    const contextPrompt = `Write a short, engaging LinkedIn connection message (under ${FREE_NOTE_LIMIT} characters, STRICT LIMIT) for this prospect.
Prospect Details:
- Name: ${fullName}
- Company: ${company || 'Unknown'}
- Job Title: ${jobTitle || 'Unknown'}
- Location: ${location || 'Unknown'}

My Brand/Product Details:
- My Company: ${userMemory?.companyName || 'Go4Database'}
- My Job Title: ${userMemory?.jobTitle || 'Founder'}
- Value Proposition: ${userMemory?.companyDesc || 'Building advanced B2B platforms'}
- Brand Voice/Tone: ${userMemory?.preferredTone || 'Friendly, professional, short'}

Instructions: 
- Be authentic and direct.
- Reference their role or company if appropriate.
- Keep it under ${FREE_NOTE_LIMIT - 10} characters total so it fits LinkedIn's limit for free accounts.
- Return ONLY the connection message text, no quotes, no intros.`;

    let generatedMessage = '';
    try {
      generatedMessage = await callGemini(
        "You are an expert sales personalization assistant. Write short, ultra-compelling outreach notes.",
        contextPrompt
      );
    } catch (e) {
      // Fallback message
      generatedMessage = `Hi ${firstName || 'there'}, noticed your profile and background in ${company || 'your industry'}. Would love to connect and share insights!`;
    }

    // Same limit and trimming the sender uses (executor → fitNoteToLimit), so the preview
    // shows exactly what would go out.
    generatedMessage = fitNoteToLimit(generatedMessage, FREE_NOTE_LIMIT).text;

    return res.json({
      message: generatedMessage
    });
  } catch (error: any) {
    console.error('Personalization preview error:', error);
    return res.status(500).json({ error: error.message || 'Failed to generate personalization preview' });
  }
});

// Delete Campaign
router.delete('/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;

  try {
    const campaign = await prisma.campaign.findUnique({
      where: { id }
    });

    if (!campaign) {
      return res.status(404).json({ error: 'Campaign not found' });
    }

    if (campaign.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    // CampaignProspect/OutreachEvent both cascade-delete with the campaign (see
    // schema.prisma). If this campaign is RUNNING, the campaign runner's 10s tick may have a
    // prospect actively mid-flight in the browser right now (status PROCESSING) — deleting the
    // campaign out from under it yanks that very row, so when the in-flight execution finishes
    // and tries to write its real outcome, the update throws "record not found", which aborts
    // that whole tick's for-loop and silently skips every OTHER user's campaign due for
    // processing in the same tick. Worse, a connection request already sent to LinkedIn in that
    // window would leave no DB record at all. Require pausing (and the in-flight prospect to
    // actually finish) before a running campaign can be deleted.
    if (campaign.status === 'RUNNING') {
      return res.status(409).json({ error: 'Pause the campaign before deleting it.' });
    }
    // Also covers PROCESSING. Today's sends and outstanding invitations must stay on record:
    // the cascade would otherwise erase them from the account's daily budget.
    const blocker = await campaignDeletionBlocker(campaign);
    if (blocker) {
      return res.status(409).json({ error: blocker });
    }

    await prisma.campaign.delete({
      where: { id }
    });

    return res.json({ message: 'Campaign deleted successfully' });
  } catch (error: any) {
    console.error('Delete campaign error:', error);
    return res.status(500).json({ error: error.message || 'Failed to delete campaign' });
  }
});

// Get campaign status
router.get('/:id/status', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const campaign = await prisma.campaign.findUnique({
      where: { id: req.params.id },
      select: { id: true, status: true, userId: true }
    });
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });
    if (campaign.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }
    return res.json({ id: campaign.id, status: campaign.status });
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed' });
  }
});

// Get campaign outreach timeline events
router.get('/:id/timeline', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const campaign = await prisma.campaign.findUnique({ where: { id: req.params.id } });
    if (!campaign) {
      return res.status(404).json({ error: 'Campaign not found' });
    }
    if (campaign.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized to view this campaign' });
    }

    const events = await prisma.outreachEvent.findMany({
      where: { campaignId: req.params.id },
      orderBy: { timestamp: 'desc' },
      take: 50
    });
    return res.json(events);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed' });
  }
});

// Get global and campaign-specific analytics
router.get('/analytics/report', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const totalCampaigns = await prisma.campaign.count({ where: { userId } });
    const totalProspects = await prisma.campaignProspect.count({ where: { campaign: { userId } } });
    const sent = await prisma.campaignProspect.count({ where: { status: 'INVITED', campaign: { userId } } });
    const accepted = await prisma.campaignProspect.count({ where: { status: 'ACCEPTED', campaign: { userId } } });
    const failed = await prisma.campaignProspect.count({ where: { status: 'FAILED', campaign: { userId } } });

    // Denominator is everyone ever actually invited (still-pending + accepted + failed), not
    // just the still-pending "sent" bucket — dividing by that alone would make acceptanceRate
    // wildly overstated (e.g. >100%) once most invites have already resolved to accepted/failed.
    // Denominator = invitations that actually went out (recorded sentAt, or a status that
    // implies one). FAILED attempts never reached LinkedIn and are excluded.
    const totalOutbound = await prisma.campaignProspect.count({
      where: { campaign: { userId }, OR: [{ sentAt: { not: null } }, { status: { in: ['INVITED', 'ACCEPTED', 'IGNORED'] } }] }
    });
    const acceptanceRate = totalOutbound > 0 ? Math.round((accepted / totalOutbound) * 100) : 0;
    const responseRate = acceptanceRate;

    return res.json({
      totalCampaigns,
      totalProspects,
      sent,
      accepted,
      failed,
      acceptanceRate,
      responseRate
    });
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed' });
  }
});

// Export prospects to CSV/JSON format
router.get('/:id/export', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const format = req.query.format as string; // 'csv' or 'json'

  try {
    const campaign = await prisma.campaign.findUnique({ where: { id } });
    if (!campaign) {
      return res.status(404).json({ error: 'Campaign not found' });
    }
    if (campaign.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized to export this campaign' });
    }

    const prospects = await prisma.campaignProspect.findMany({
      where: { campaignId: id }
    });

    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="campaign_${id}_export.csv"`);
      
      let csv = "First Name,Last Name,Company,Job Title,Email,Location,Status,LinkedIn URL\n";
      prospects.forEach((p) => {
        csv += `"${p.firstName || ''}","${p.lastName || ''}","${p.company || ''}","${p.jobTitle || ''}","${p.email || ''}","${p.location || ''}","${p.status}","${p.linkedinUrl}"\n`;
      });
      return res.send(csv);
    }

    return res.json(prospects);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed' });
  }
});

// Get searchable Audit Logs
router.get('/logs/audit', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { search } = req.query;
  try {
    const logs = await prisma.auditLog.findMany({
      where: {
        userId: req.userId!,
        ...(search ? {
          action: { contains: search as string }
        } : {})
      },
      orderBy: { timestamp: 'desc' },
      take: 100
    });
    return res.json(logs);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed' });
  }
});

// Get unread notifications
router.get('/notifications/unread', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const notifications = await prisma.notification.findMany({
      where: { userId: req.userId!, read: false },
      orderBy: { createdAt: 'desc' }
    });
    return res.json(notifications);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed' });
  }
});

// Mark notification as read
router.patch('/notifications/:nid/read', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const notification = await prisma.notification.findUnique({ where: { id: req.params.nid } });
    if (!notification) {
      return res.status(404).json({ error: 'Notification not found' });
    }
    if (notification.userId !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    const updated = await prisma.notification.update({
      where: { id: req.params.nid },
      data: { read: true }
    });
    return res.json(updated);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed' });
  }
});

// An interrupted or unconfirmed Send is never automatically retried. The operator must
// inspect the LinkedIn profile and record the observed outcome first.
router.post('/prospects/:pid/reconcile', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const decision = req.body?.decision;
  if (req.body?.confirmedOnLinkedIn !== true || !['NOT_SENT', 'INVITED', 'ACCEPTED'].includes(decision)) {
    return res.status(400).json({ error: 'Check LinkedIn, then confirm NOT_SENT, INVITED, or ACCEPTED.' });
  }
  try {
    const prospect = await prisma.campaignProspect.findUnique({
      where: { id: req.params.pid },
      include: { campaign: { select: { id: true, userId: true } } }
    });
    if (!prospect || prospect.campaign.userId !== req.userId) return res.status(404).json({ error: 'Prospect not found.' });
    if (prospect.status !== 'REVIEW_REQUIRED') return res.status(409).json({ error: 'This invitation does not need reconciliation.' });
    const saved = await reconcileInvitation(prospect, decision as InvitationDecision);
    if (!saved) return res.status(409).json({ error: 'Invitation state changed. Refresh before retrying.' });
    addCampaignLog(prospect.campaignId, `Invitation for ${prospect.firstName || 'prospect'} reviewed: ${decision}.`);
    await broadcastCampaignUpdates(prospect.campaignId, prospect.campaign.userId);
    return res.json(saved);
  } catch (error: any) {
    console.error('Reconcile invitation error:', error);
    return res.status(500).json({ error: 'Failed to reconcile invitation.' });
  }
});

// Manual retry for a prospect connection request
router.post('/prospects/:pid/retry', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const updated = await retryProspect(req.params.pid, req.userId!);
    return res.json(updated);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed' });
  }
});

export default router;
