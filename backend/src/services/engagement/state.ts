// Persistent engagement state changes shared by the runs, the routes and the Inbox send paths:
// pausing, and the re-engagement ledger. Imports only the database (automation.ts imports this).

import prisma from '../../db';
import { dayBoundsInTimezone } from '../dayBounds';
import { sendNotification } from '../notificationCenter';
import { addDays } from './rules';

export const NOT_FIT_RECHECK_DAYS = 30;

/** 09:00 on the next local day in `timezone`. */
export function nextLocalMorning(now: Date, timezone: string): Date {
  const { end } = dayBoundsInTimezone(now, timezone || 'UTC');
  return new Date(end.getTime() + 9 * 3_600_000);
}

export function isPaused(settings: { pausedUntil: Date | null } | null | undefined, now = new Date()): boolean {
  return !!settings?.pausedUntil && settings.pausedUntil.getTime() > now.getTime();
}

const PAUSE_TEXT = {
  CAPTCHA: 'LinkedIn asked for a security check',
  LOGGED_OUT: 'LinkedIn is signed out in the browser',
} as const;

/** Stops all engagement until tomorrow morning and tells the user why. */
export async function pauseEngagement(userId: string, kind: keyof typeof PAUSE_TEXT, timezone: string, now = new Date()): Promise<Date> {
  const until = nextLocalMorning(now, timezone);
  const reason = `${PAUSE_TEXT[kind]}. Engagement is paused until tomorrow morning.`;
  await prisma.engagementSettings.upsert({
    where: { userId },
    create: { userId, pausedUntil: until, pauseReason: reason },
    update: { pausedUntil: until, pauseReason: reason },
  });
  await sendNotification(userId, null, 'ENGAGEMENT_PAUSED', `${reason} Solve it in the browser, then click Resume in Settings → Autopilot.`);
  return until;
}

type ReengageDraft = { id: string; userId: string; kind?: string | null; linkedinUrl: string | null };

/** A re-engagement message went out (from the Inbox or automatically): start the cooldown. */
export async function markReengageSent(reply: ReengageDraft, now = new Date()): Promise<void> {
  if (reply.kind !== 'REENGAGE' || !reply.linkedinUrl) return;
  const settings = await prisma.engagementSettings.findUnique({ where: { userId: reply.userId }, select: { reengageCooldownDays: true } });
  const cooldown = settings?.reengageCooldownDays ?? 90;
  await prisma.reengagementContact.updateMany({
    where: { userId: reply.userId, threadUrl: reply.linkedinUrl },
    data: { verdict: 'CONTACTED', contactedAt: now, nextEligibleAt: addDays(now, cooldown), reason: 'Re-engagement message sent.' },
  });
}

/** They wrote since the draft was made: never send it; look again after another quiet period. */
export async function cancelReengageDraft(reply: ReengageDraft, now = new Date()): Promise<void> {
  await prisma.suggestedReply.updateMany({
    where: { id: reply.id, status: { in: ['PENDING', 'APPROVED', 'PROCESSING'] } },
    data: { status: 'REJECTED' },
  });
  if (!reply.linkedinUrl) return;
  const settings = await prisma.engagementSettings.findUnique({ where: { userId: reply.userId }, select: { reengageSilentDays: true } });
  await prisma.reengagementContact.updateMany({
    where: { userId: reply.userId, threadUrl: reply.linkedinUrl },
    data: { verdict: 'FIT', draftId: null, reason: 'They replied — draft cancelled, nothing sent.', nextEligibleAt: addDays(now, settings?.reengageSilentDays ?? 30) },
  });
}

/** Stored conversation text → key of its newest message (inverse of rules.formatConversation). */
export { lastKeyFromConversationText } from './rules';
