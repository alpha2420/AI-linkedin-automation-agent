// When the Co-Pilot sweep should run engagement, and the two entry points it uses: one inside its
// own account lock, one that takes the lock itself (the sweep returns early when invites are done
// for the day, but engagement may still be due).

import { withAccountLock, LockBusyError } from '../accountLock';
import { isWithinCampaignSchedule } from '../campaignSchedule';
import { campaignDayKey } from '../dayBounds';
import { defaultAccount } from './budget';
import { getSettingsRow, type EngagementSettingsRow } from './settings';
import { isPaused } from './state';
import { browserIsRunning, runFeedNow, runReengageNow } from './runtime';

export const FEED_EVERY_MS = 3 * 3_600_000;
export const REENGAGE_FROM_HOUR = 10;

function localHour(now: Date, tz: string): number {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(now));
}

/** Pure: which engagement runs are due now. */
export function engagementDue(
  settings: Pick<EngagementSettingsRow, 'feedEnabled' | 'reengageEnabled' | 'lastFeedRunAt' | 'lastReengageRunAt' | 'pausedUntil'>,
  account: { timezone: string; workingDays: string; workingHours: string; companyWorkspaceActive: boolean } | null,
  now = new Date(),
): { feed: boolean; reengage: boolean } {
  const none = { feed: false, reengage: false };
  if (!account || account.companyWorkspaceActive || isPaused(settings, now)) return none;
  const tz = account.timezone || 'UTC';
  if (!isWithinCampaignSchedule({ workingDays: account.workingDays, workingHours: account.workingHours, timezone: tz }, now)) return none;
  const feed = settings.feedEnabled && (!settings.lastFeedRunAt || now.getTime() - settings.lastFeedRunAt.getTime() >= FEED_EVERY_MS);
  const reengage = settings.reengageEnabled
    && localHour(now, tz) >= REENGAGE_FROM_HOUR
    && (!settings.lastReengageRunAt || campaignDayKey(settings.lastReengageRunAt, tz) !== campaignDayKey(now, tz));
  return { feed, reengage };
}

async function dueFor(userId: string, now: Date) {
  const [settings, account] = await Promise.all([getSettingsRow(userId), defaultAccount(userId)]);
  return engagementDue(settings, account as any, now);
}

/** Runs whatever engagement is due. The caller already holds the account lock. */
export async function runDueEngagement(userId: string, now = new Date()): Promise<void> {
  const due = await dueFor(userId, now);
  try {
    if (due.feed) await runFeedNow(userId);
    if (due.reengage) await runReengageNow(userId);
  } catch (err: any) {
    console.error(`[Engagement] Run failed for ${userId}:`, err?.message || err);
  }
}

/** Same, taking the account lock itself; a busy lock skips this sweep silently. */
export async function runDueEngagementLocked(userId: string, now = new Date()): Promise<void> {
  const due = await dueFor(userId, now);
  if (!due.feed && !due.reengage) return;
  if (!(await browserIsRunning(userId))) return;
  try {
    await withAccountLock(userId, () => runDueEngagement(userId, now));
  } catch (err) {
    if (err instanceof LockBusyError) return;
    console.error(`[Engagement] Locked run failed for ${userId}:`, (err as any)?.message || err);
  }
}
