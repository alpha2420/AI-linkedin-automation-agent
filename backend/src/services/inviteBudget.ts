// One invitation budget per LinkedIn account, shared by every way the app sends a connection
// request: campaigns, single invites, the Co-Pilot sweep and lead-finder invites.
//
// LinkedIn publishes no official numbers. These defaults follow the widely reported 2026
// practice for staying clear of restrictions:
//   • about 100 invitations per rolling week, whatever the plan;
//   • a new account ramps up over two weeks instead of starting at full speed;
//   • a low acceptance rate is the strongest restriction signal, so it halves the pace.

import prisma from '../db';
import { dayBoundsInTimezone } from './dayBounds';

export const WEEKLY_INVITE_LIMIT = Math.max(10, Math.min(200, Number(process.env.WEEKLY_INVITE_LIMIT) || 100));
export const DEFAULT_DAILY_INVITES = 15;
/** Days since the account's first invite from this app → max invites per day. */
export const WARMUP_STEPS: Array<{ untilDay: number; cap: number }> = [
  { untilDay: 7, cap: 8 },
  { untilDay: 14, cap: 12 },
];
/** Acceptance is judged on invites sent 7–30 days ago (time to answer), once there are enough. */
export const LOW_ACCEPTANCE = { minSample: 30, belowPercent: 15 };

export interface InviteActivity {
  today: number;
  week: number;
  firstSentAt: Date | null;
  /** Invites sent 7–30 days ago, and how many of those were accepted. */
  sampleSent: number;
  sampleAccepted: number;
}

export interface InviteAllowance {
  configuredDaily: number;
  /** The daily cap actually applied today (configured, or lower for warm-up / low acceptance). */
  dailyLimit: number;
  weeklyLimit: number;
  today: number;
  week: number;
  remainingToday: number;
  /** Why dailyLimit is below the configured value, in plain words. */
  slowedBecause: string | null;
  /** Why no invite may be sent right now, or null when one may. */
  blocked: string | null;
}

export function inviteAllowance(configuredDaily: number, a: InviteActivity, now = new Date()): InviteAllowance {
  const configured = Math.max(1, Math.round(configuredDaily || DEFAULT_DAILY_INVITES));
  let daily = configured;
  let slowedBecause: string | null = null;

  const ageDays = a.firstSentAt ? Math.floor((now.getTime() - a.firstSentAt.getTime()) / 86_400_000) : 0;
  const step = WARMUP_STEPS.find((s) => ageDays < s.untilDay);
  if (step && step.cap < daily) {
    daily = step.cap;
    slowedBecause = `Warming up a new account: up to ${step.cap} invites a day until day ${step.untilDay}.`;
  }

  if (a.sampleSent >= LOW_ACCEPTANCE.minSample) {
    const rate = Math.round((a.sampleAccepted / a.sampleSent) * 100);
    if (rate < LOW_ACCEPTANCE.belowPercent) {
      const halved = Math.max(3, Math.ceil(daily / 2));
      if (halved < daily) {
        daily = halved;
        slowedBecause = `Only ${rate}% of recent invites were accepted, so sending is slowed to ${halved} a day. Better targeting or a shorter note usually helps.`;
      }
    }
  }

  const weeklyLimit = WEEKLY_INVITE_LIMIT;
  const blocked = a.week >= weeklyLimit
    ? `Weekly safety limit reached (${a.week}/${weeklyLimit} invites in the last 7 days). Sending resumes as older invites leave the 7-day window.`
    : a.today >= daily
      ? `Daily limit reached (${a.today}/${daily} invites today).`
      : null;

  return {
    configuredDaily: configured,
    dailyLimit: daily,
    weeklyLimit,
    today: a.today,
    week: a.week,
    remainingToday: blocked ? 0 : Math.min(daily - a.today, weeklyLimit - a.week),
    slowedBecause,
    blocked,
  };
}

/** The account that sends for this user/campaign: the given one, else the user's first. */
export async function resolveSendingAccount(userId: string, accountId: string | null) {
  const first = await prisma.linkedInAccount.findFirst({ where: { userId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  const account = accountId ? await prisma.linkedInAccount.findUnique({ where: { id: accountId } }) : first;
  return { account, isDefault: !!account && account.id === first?.id };
}

/** Every invitation this account has sent, across all sources. */
export async function inviteActivity(userId: string, accountId: string | null, timezone: string, now = new Date()): Promise<InviteActivity> {
  const { account, isDefault } = await resolveSendingAccount(userId, accountId);
  const { start, end } = dayBoundsInTimezone(now, timezone);
  const weekStart = new Date(now.getTime() - 7 * 86_400_000);
  const sampleFrom = new Date(now.getTime() - 30 * 86_400_000);

  // Campaign invites from this account (legacy campaigns without an account use the default one).
  const campaignScope = account
    ? { OR: [{ accountId: account.id }, ...(isDefault ? [{ accountId: null, userId }] : [])] }
    : { userId, accountId: null };
  // Single invites and lead-finder invites always run on the user's default account.
  const userLevel = !account || isDefault;

  const between = (from: Date, to: Date) => ({ sentAt: { gte: from, lt: to } });
  const [cToday, cWeek, cFirst, cSample, cSampleOk] = await Promise.all([
    prisma.campaignProspect.count({ where: { campaign: campaignScope, ...between(start, end) } }),
    prisma.campaignProspect.count({ where: { campaign: campaignScope, sentAt: { gte: weekStart } } }),
    prisma.campaignProspect.aggregate({ where: { campaign: campaignScope, sentAt: { not: null } }, _min: { sentAt: true } }),
    prisma.campaignProspect.count({ where: { campaign: campaignScope, ...between(sampleFrom, weekStart) } }),
    prisma.campaignProspect.count({ where: { campaign: campaignScope, ...between(sampleFrom, weekStart), status: 'ACCEPTED' } }),
  ]);

  let today = cToday, week = cWeek, sampleSent = cSample, sampleAccepted = cSampleOk;
  let firstSentAt: Date | null = cFirst._min.sentAt ?? null;

  if (userLevel) {
    const [rToday, rWeek, rFirst, rSample, rSampleOk, pToday, pWeek, pFirst, pSample, pSampleOk] = await Promise.all([
      prisma.connectionRequest.count({ where: { userId, ...between(start, end) } }),
      prisma.connectionRequest.count({ where: { userId, sentAt: { gte: weekStart } } }),
      prisma.connectionRequest.aggregate({ where: { userId, sentAt: { not: null } }, _min: { sentAt: true } }),
      prisma.connectionRequest.count({ where: { userId, ...between(sampleFrom, weekStart) } }),
      prisma.connectionRequest.count({ where: { userId, ...between(sampleFrom, weekStart), status: 'ACCEPTED' } }),
      prisma.prospect.count({ where: { userId, ...between(start, end) } }),
      prisma.prospect.count({ where: { userId, sentAt: { gte: weekStart } } }),
      prisma.prospect.aggregate({ where: { userId, sentAt: { not: null } }, _min: { sentAt: true } }),
      prisma.prospect.count({ where: { userId, ...between(sampleFrom, weekStart) } }),
      prisma.prospect.count({ where: { userId, ...between(sampleFrom, weekStart), status: { in: ['ACCEPTED', 'MEETING_OFFERED'] } } }),
    ]);
    today += rToday + pToday;
    week += rWeek + pWeek;
    sampleSent += rSample + pSample;
    sampleAccepted += rSampleOk + pSampleOk;
    for (const d of [rFirst._min.sentAt, pFirst._min.sentAt]) {
      if (d && (!firstSentAt || d < firstSentAt)) firstSentAt = d;
    }
  }
  return { today, week, firstSentAt, sampleSent, sampleAccepted };
}

/** Single and lead-finder invites already queued but not sent yet (they will use budget). */
export async function queuedUserInvites(userId: string): Promise<number> {
  const [r, p] = await Promise.all([
    prisma.connectionRequest.count({ where: { userId, status: { in: ['APPROVED', 'PROCESSING'] } } }),
    prisma.prospect.count({ where: { userId, status: { in: ['APPROVED', 'PROCESSING'] } } }),
  ]);
  return r + p;
}

/** Why a new single/lead-finder invite can't be queued now, or null if it can. */
export async function userInviteBlocked(userId: string): Promise<string | null> {
  const [a, queued] = await Promise.all([accountInviteAllowance(userId, null), queuedUserInvites(userId)]);
  if (a.blocked) return a.blocked;
  if (queued >= a.remainingToday) {
    return `${queued} invite${queued === 1 ? ' is' : 's are'} already queued, which uses today's remaining allowance (${a.today}/${a.dailyLimit} sent today${a.slowedBecause ? `; ${a.slowedBecause}` : ''}). Try again tomorrow.`;
  }
  return null;
}

/** The allowance for one account right now. */
export async function accountInviteAllowance(userId: string, accountId: string | null, now = new Date()): Promise<InviteAllowance & { accountId: string | null; timezone: string }> {
  const { account } = await resolveSendingAccount(userId, accountId);
  const timezone = account?.timezone || 'UTC';
  const activity = await inviteActivity(userId, account?.id ?? null, timezone, now);
  return { ...inviteAllowance(account?.dailyLimit ?? DEFAULT_DAILY_INVITES, activity, now), accountId: account?.id ?? null, timezone };
}

// ── Free-account note allowance ────────────────────────────────────────────────────────────
// Free LinkedIn accounts can add a note to only a few invites a month (3 in 2026). Once
// LinkedIn shows its "out of free custom notes" Premium popup, remember it until the month
// ends so later invites go straight to "Send without a note" instead of hitting the popup
// again on every profile.

const noteAllowanceGoneUntil = new Map<string, number>();

/** One key per LinkedIn account, so campaigns and single invites share the same memory. */
export async function noteAllowanceKey(userId: string, accountId: string | null): Promise<string> {
  const { account } = await resolveSendingAccount(userId, accountId);
  return account?.id || `user:${userId}`;
}

export function startOfNextMonthUtc(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

export function markNoteAllowanceUsedUp(accountKey: string, now = new Date()): void {
  noteAllowanceGoneUntil.set(accountKey, startOfNextMonthUtc(now).getTime());
}

export function noteAllowanceUsedUp(accountKey: string, now = new Date()): boolean {
  const until = noteAllowanceGoneUntil.get(accountKey);
  if (!until) return false;
  if (now.getTime() >= until) {
    noteAllowanceGoneUntil.delete(accountKey);
    return false;
  }
  return true;
}
