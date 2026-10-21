import prisma from '../db';

const SYSTEMIC_FAILURE_REASONS = new Set([
  'UI_INTERACTION_ERROR', 'CONNECT_BUTTON_MISSING', 'NO_BROWSER_SESSION', 'NETWORK_ERROR', 'PROXY_FAILURE', 'TIMEOUT'
]);

/** A missing browser is account-wide and should stop sending after the first failed lead. */
export function isImmediateInfrastructureFailure(reason: string | undefined): boolean {
  return reason === 'NO_BROWSER_SESSION';
}

export function isProxyFailure(message: string | null | undefined): boolean {
  return /\b407\b|ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED|proxy authentication required/i.test(message || '');
}

/** A few bad profiles are normal; repeated browser failures should stop the queue. */
export function hasRepeatedOutreachFailures(recent: { status: string; reason: string | null }[]): boolean {
  return recent.length >= 3 && recent.slice(0, 3).every(item =>
    ['FAILED', 'SKIPPED'].includes(item.status) && SYSTEMIC_FAILURE_REASONS.has(item.reason || '')
  );
}

/** Stop every campaign that uses a managed browser after an account-wide failure. */
export async function pauseCampaignsForAccount(accountId: string, userId: string, sessionExpired: boolean): Promise<string[]> {
  return prisma.$transaction(async tx => {
    const defaultAccount = await tx.linkedInAccount.findFirst({
      where: { userId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true }
    });
    const where = {
      userId,
      status: { in: ['RUNNING', 'WAITING'] },
      OR: [
        { accountId },
        ...(defaultAccount?.id === accountId ? [{ accountId: null, userId }] : [])
      ]
    };
    const campaigns = await tx.campaign.findMany({ where, select: { id: true } });
    if (sessionExpired) {
      await tx.linkedInAccount.updateMany({
        where: { id: accountId, userId, status: { not: 'ARCHIVED' } },
        data: { status: 'DISCONNECTED' }
      });
    }
    await tx.campaign.updateMany({ where, data: { status: 'PAUSED' } });
    return campaigns.map(campaign => campaign.id);
  });
}
