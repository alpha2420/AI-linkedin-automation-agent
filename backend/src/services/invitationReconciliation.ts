import prisma from '../db';

export type InvitationDecision = 'NOT_SENT' | 'INVITED' | 'ACCEPTED';

export async function reconcileInvitation(
  prospect: { id: string; campaignId: string; sentAt: Date | null; lastAttempt?: Date | null },
  decision: InvitationDecision,
  adminActivity?: { accountId: string | null; message: string }
) {
  const now = new Date();
  const status = decision === 'NOT_SENT' ? 'PENDING' : decision;
  // The invitation went out (if at all) during the attempt, not when the operator looked.
  // Counting it on the attempt's day keeps daily budgets and "sent" reports accurate.
  const sentAt = prospect.sentAt || prospect.lastAttempt || now;
  const changed = await prisma.$transaction(async tx => {
    const result = await tx.campaignProspect.updateMany({
      where: { id: prospect.id, status: 'REVIEW_REQUIRED' },
      data: {
        status,
        reason: 'MANUAL_RECONCILIATION',
        errorMessage: null,
        ...(decision === 'NOT_SENT' ? { sentAt: null, acceptedAt: null } : { sentAt }),
        ...(decision === 'ACCEPTED' ? { acceptedAt: now } : {})
      }
    });
    if (result.count) {
      await tx.outreachEvent.create({
        data: { campaignId: prospect.campaignId, prospectId: prospect.id, type: 'INVITE_RECONCILED', message: `Operator checked LinkedIn and marked invitation ${decision}.` }
      });
      if (adminActivity) {
        await tx.adminActivity.create({
          data: { accountId: adminActivity.accountId, campaignId: prospect.campaignId, type: 'INVITE_RECONCILED', message: adminActivity.message, metadata: JSON.stringify({ prospectId: prospect.id, decision }) }
        });
      }
    }
    return result.count;
  });
  return changed === 1 ? prisma.campaignProspect.findUniqueOrThrow({ where: { id: prospect.id } }) : null;
}
