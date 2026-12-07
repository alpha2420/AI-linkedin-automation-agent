import prisma from '../../db';

/** Returns the trimmed reason when the body is a valid emergency-stop request, else an error. */
export function validateEmergencyStop(body: unknown): { ok: true; reason: string } | { ok: false; error: string } {
  const value = (body || {}) as Record<string, unknown>;
  if (value.confirm !== 'STOP') return { ok: false, error: 'Type STOP to confirm the emergency stop.' };
  const reason = typeof value.reason === 'string' ? value.reason.trim() : '';
  if (reason.length < 3 || reason.length > 300) return { ok: false, error: 'Enter a reason of 3 to 300 characters.' };
  return { ok: true, reason };
}

/**
 * Platform-wide stop. Uses the same guarded status write as the runner and user deactivation
 * (RUNNING/WAITING -> PAUSED, never touching finished campaigns) and turns off every enabled
 * account chat automation. It does not close browsers: an in-flight browser action finishes
 * and records its outcome, and nothing new starts on the next worker tick.
 */
export async function emergencyStop(reason: string, actorId: string | undefined) {
  const stoppedAt = new Date();
  return prisma.$transaction(async tx => {
    const paused = await tx.campaign.updateMany({ where: { status: { in: ['RUNNING', 'WAITING'] } }, data: { status: 'PAUSED' } });
    const chat = await tx.accountChatAutomation.updateMany({ where: { enabled: true }, data: { enabled: false } });
    await tx.adminActivity.create({
      data: {
        type: 'EMERGENCY_STOP',
        message: `Emergency stop by an administrator: ${paused.count} campaign${paused.count === 1 ? '' : 's'} paused and chat automation disabled on ${chat.count} account${chat.count === 1 ? '' : 's'}. Reason: ${reason}`,
        metadata: JSON.stringify({ actorId, reason, pausedCampaigns: paused.count, disabledChatAutomation: chat.count })
      }
    });
    return { pausedCampaigns: paused.count, disabledChatAutomation: chat.count, stoppedAt: stoppedAt.toISOString() };
  });
}
