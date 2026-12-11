import prisma from '../db';
import { validateCampaignTransition, validateProspectTransition } from './stateMachine';
import { accountSendBudget, addCampaignLog, broadcastCampaignUpdates } from './campaignRunner';
import { emitExecutionLog } from './linkedinExecutor';
import { sendNotification } from './notificationCenter';

const processingProspectIds = new Set<string>();

/**
 * Recovers interrupted execution tasks (status: PROCESSING) upon server restart.
 * A send may have succeeded just before the worker died. Never queue it again blindly.
 */
export async function recoverInterruptedJobs() {
  console.log('[QueueManager] Running boot recovery scan for interrupted prospects...');
  
  const interrupted = await prisma.campaignProspect.findMany({
    where: { status: 'PROCESSING' },
    include: { campaign: { select: { userId: true, name: true } } }
  });

  for (const p of interrupted) {
    await prisma.$transaction(async tx => {
      const updated = await tx.campaignProspect.updateMany({
        where: { id: p.id, status: 'PROCESSING' },
        data: {
          status: 'REVIEW_REQUIRED',
          reason: 'INTERRUPTED_SEND',
          errorMessage: 'Worker stopped during an invitation. Check this profile on LinkedIn before deciding whether to retry.'
        }
      });
      if (updated.count) {
        await tx.campaign.updateMany({
          where: { id: p.campaignId, status: { in: ['RUNNING', 'WAITING'] } },
          data: { status: 'PAUSED' }
        });
      }
    });
    addCampaignLog(p.campaignId, `Invitation outcome for ${p.firstName || ''} ${p.lastName || ''} needs review after worker restart. Campaign paused.`);
    await sendNotification(p.campaign.userId, p.campaignId, 'CAMPAIGN_REVIEW_REQUIRED',
      `Campaign "${p.campaign.name}" paused after an interrupted invitation. Check LinkedIn before retrying.`).catch(err => {
      console.error('[QueueManager] Could not create recovery notification:', err);
    });
  }
  console.log(`[QueueManager] Recovery complete: ${interrupted.length} interrupted invitation(s) held for review.`);
}

/**
 * Reserves a prospect for processing, ensuring no duplicate executions.
 */
export function reserveProspect(prospectId: string): boolean {
  if (processingProspectIds.has(prospectId)) {
    return false; // Already running elsewhere
  }
  processingProspectIds.add(prospectId);
  return true;
}

/**
 * Releases a prospect from reservation once execution completes or fails.
 */
export function releaseProspect(prospectId: string) {
  processingProspectIds.delete(prospectId);
}

/**
 * Returns current size of the active processing set.
 */
export function getActiveQueueLength(): number {
  return processingProspectIds.size;
}

/**
 * Pause a running campaign
 */
export async function pauseCampaign(campaignId: string, userId: string) {
  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId } });
  if (!campaign || campaign.userId !== userId) throw new Error('Campaign not found');
  const userCompanyWorkspaceActive = await prisma.linkedInAccount.findFirst({
    where: { userId: campaign.userId, companyWorkspaceActive: true },
    select: { id: true }
  });
  if (userCompanyWorkspaceActive) {
    throw new Error('End the active Company Page workspace before resuming a campaign.');
  }

  validateCampaignTransition(campaign.status as any, 'PAUSED');

  const updated = await prisma.campaign.update({
    where: { id: campaignId },
    data: { status: 'PAUSED' }
  });

  addCampaignLog(campaignId, 'Campaign paused by operator.');
  emitExecutionLog(userId, campaignId, 'Campaign execution PAUSED by operator.');
  await broadcastCampaignUpdates(campaignId, userId);

  return updated;
}

/**
 * Resume a paused campaign
 */
export async function resumeCampaign(campaignId: string, userId: string) {
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    include: { linkedInAccount: { select: { companyWorkspaceActive: true, status: true } } }
  });
  if (!campaign || campaign.userId !== userId) throw new Error('Campaign not found');
  if (campaign.linkedInAccount?.companyWorkspaceActive) {
    throw new Error('End the Company Page workspace before resuming this campaign.');
  }
  if (campaign.accountId && campaign.linkedInAccount?.status !== 'CONNECTED') {
    throw new Error('Confirm that this managed LinkedIn account is signed in before resuming the campaign.');
  }
  if (await prisma.campaignProspect.count({ where: { campaignId, status: 'REVIEW_REQUIRED' } }) > 0) {
    throw new Error('Review the unconfirmed invitations before resuming this campaign.');
  }
  if ((await accountSendBudget(campaign))?.reviewRequired) {
    throw new Error('Another campaign on this LinkedIn account has an unconfirmed invitation. Review it before resuming.');
  }

  validateCampaignTransition(campaign.status as any, 'RUNNING');

  const result = await prisma.campaign.updateMany({
    where: { id: campaignId, user: { linkedInAccounts: { none: { companyWorkspaceActive: true } } }, OR: [{ accountId: null }, { linkedInAccount: { is: { companyWorkspaceActive: false, status: 'CONNECTED' } } }] },
    data: { status: 'RUNNING' }
  });
  if (result.count === 0) throw new Error('Confirm account sign-in and end Company Page mode before resuming this campaign.');
  const updated = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } });

  addCampaignLog(campaignId, 'Campaign resumed by operator.');
  emitExecutionLog(userId, campaignId, '▶ Campaign execution RESUMED.');
  await broadcastCampaignUpdates(campaignId, userId);

  return updated;
}

/**
 * Cancel a campaign
 */
export async function cancelCampaign(campaignId: string, userId: string) {
  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId } });
  if (!campaign || campaign.userId !== userId) throw new Error('Campaign not found');

  validateCampaignTransition(campaign.status as any, 'CANCELLED');

  const updated = await prisma.campaign.update({
    where: { id: campaignId },
    data: { status: 'CANCELLED' }
  });

  // Reset any processing/pending prospects in this campaign to skipped or blocked
  await prisma.campaignProspect.updateMany({
    where: { campaignId, status: { in: ['PENDING', 'PROCESSING'] } },
    data: { status: 'SKIPPED', reason: 'Campaign cancelled by operator.' }
  });

  addCampaignLog(campaignId, 'Campaign cancelled.');
  emitExecutionLog(userId, campaignId, 'Campaign execution CANCELLED. Pending jobs flushed.');
  await broadcastCampaignUpdates(campaignId, userId);

  return updated;
}

/**
 * Retries a failed prospect invite
 */
export async function retryProspect(prospectId: string, userId: string) {
  const prospect = await prisma.campaignProspect.findUnique({
    where: { id: prospectId },
    include: { campaign: true }
  });

  if (!prospect) throw new Error('Prospect not found');
  if (prospect.campaign.userId !== userId) throw new Error('Unauthorized to retry this prospect');
  if (prospect.status === 'REVIEW_REQUIRED') {
    throw new Error('Check this profile on LinkedIn and reconcile the invitation before retrying.');
  }

  validateProspectTransition(prospect.status as any, 'PENDING');

  const updated = await prisma.campaignProspect.update({
    where: { id: prospectId },
    data: {
      status: 'PENDING',
      retryCount: 0,
      errorMessage: null,
      reason: 'Retried manually by operator'
    }
  });

  emitExecutionLog(userId, prospect.campaignId, `Queued retry manually for prospect: ${prospect.firstName || ''} ${prospect.lastName || ''}`);
  await broadcastCampaignUpdates(prospect.campaignId, userId);

  return updated;
}
