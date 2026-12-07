import type { Campaign } from '@prisma/client';
import prisma from '../../db';
import { accountSendBudget } from '../campaignRunner';
import { isValidCampaignTransition, type CampaignState } from '../stateMachine';

export type AdminCampaignStatus = 'RUNNING' | 'PAUSED';

export type CampaignStatusOutcome =
  | { ok: true; campaign: Campaign }
  | { ok: false; httpStatus: number; error: string };

const KNOWN_STATES = new Set<CampaignState>(['DRAFT', 'VALIDATING', 'READY', 'RUNNING', 'PAUSED', 'WAITING', 'COMPLETED', 'FAILED', 'CANCELLED']);

/**
 * The admin Start/Pause action for one campaign. Shared by PATCH /campaigns/:id/status and the
 * bulk-status endpoint so both enforce exactly the same safety checks:
 *  - only RUNNING / PAUSED can be requested;
 *  - the campaign state machine must allow the transition (a COMPLETED or CANCELLED campaign
 *    is never resurrected, and a finished campaign is never re-labelled PAUSED);
 *  - starting requires a CONNECTED managed account, no active Company workspace, and no
 *    invitation on that account awaiting review;
 *  - the start write is guarded on the account state so a concurrent Company-mode reservation
 *    wins over a stale Start click.
 * Every successful change writes the same AdminActivity row the single route always wrote.
 */
export async function changeCampaignStatus(campaignId: string, status: unknown): Promise<CampaignStatusOutcome> {
  if (status !== 'RUNNING' && status !== 'PAUSED') return { ok: false, httpStatus: 400, error: 'Campaign status must be RUNNING or PAUSED.' };
  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId }, include: { linkedInAccount: true } });
  if (!campaign) return { ok: false, httpStatus: 404, error: 'Campaign not found.' };
  const current = campaign.status as CampaignState;
  if (KNOWN_STATES.has(current) && !isValidCampaignTransition(current, status)) {
    return { ok: false, httpStatus: 409, error: `A ${current.toLowerCase()} campaign cannot be ${status === 'RUNNING' ? 'started' : 'paused'}.` };
  }
  if (status === 'RUNNING' && (!campaign.accountId || !campaign.linkedInAccount || campaign.linkedInAccount.status !== 'CONNECTED')) {
    return { ok: false, httpStatus: 409, error: 'Confirm a signed-in managed LinkedIn account before starting this campaign.' };
  }
  if (status === 'RUNNING' && campaign.linkedInAccount?.companyWorkspaceActive) {
    return { ok: false, httpStatus: 409, error: 'End this account’s company workspace before starting its campaign.' };
  }
  if (status === 'RUNNING' && (await accountSendBudget(campaign))?.reviewRequired) {
    return { ok: false, httpStatus: 409, error: 'An invitation on this LinkedIn account needs review. Resolve it before starting another campaign.' };
  }
  const result = status === 'RUNNING'
    ? await prisma.campaign.updateMany({
      where: { id: campaign.id, linkedInAccount: { is: { companyWorkspaceActive: false, status: 'CONNECTED' } } },
      data: { status }
    })
    : { count: 1 };
  if (result.count === 0) return { ok: false, httpStatus: 409, error: 'End this account’s company workspace before starting its campaign.' };
  const updated = status === 'RUNNING'
    ? await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } })
    : await prisma.campaign.update({ where: { id: campaign.id }, data: { status } });
  await prisma.adminActivity.create({
    data: { accountId: campaign.accountId, campaignId: campaign.id, type: status === 'RUNNING' ? 'CAMPAIGN_STARTED' : 'CAMPAIGN_PAUSED', message: `${campaign.name} was ${status === 'RUNNING' ? 'started' : 'paused'} by an administrator.` }
  });
  return { ok: true, campaign: updated };
}
