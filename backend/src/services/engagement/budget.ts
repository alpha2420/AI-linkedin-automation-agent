// Daily budgets for engagement, per LinkedIn account day (in the account's timezone).
// Likes are ONE budget shared by campaign warm-up and the feed autopilot, so the two together
// never exceed the account's daily like limit.

import prisma from '../../db';
import { dayBoundsInTimezone } from '../dayBounds';
import { WARMUP_LIKE_DAILY_CAP } from '../linkedin/engagement';

export const HARD_LIMITS = {
  likeMax: 40,
  commentMax: 15,
  commentAutoMax: 5,
  reengageMax: 15,
  reengageAutoMax: 10,
} as const;

export interface Budget { used: number; limit: number; remaining: number }
export interface LikeBudget extends Budget { warmUp: number; feed: number }

export function clampLimit(value: number | null | undefined, max: number, fallback: number): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(n, max);
}

/** The effective daily like limit: the user's setting (or the warm-up default) under the hard max. */
export function effectiveLikeLimit(dailyLikeLimit: number | null | undefined): number {
  return clampLimit(dailyLikeLimit ?? WARMUP_LIKE_DAILY_CAP, HARD_LIMITS.likeMax, WARMUP_LIKE_DAILY_CAP);
}

/** Automatic mode gets a lower ceiling than drafts the user reviews. */
export function effectiveCommentLimit(dailyCommentLimit: number, mode: string): number {
  const max = mode === 'AUTO' ? HARD_LIMITS.commentAutoMax : HARD_LIMITS.commentMax;
  return clampLimit(dailyCommentLimit, max, 8);
}

export function effectiveReengageLimit(dailyReengageLimit: number, mode: string): number {
  const max = mode === 'AUTO' ? HARD_LIMITS.reengageAutoMax : HARD_LIMITS.reengageMax;
  return clampLimit(dailyReengageLimit, max, 10);
}

function budget(used: number, limit: number): Budget {
  return { used, limit, remaining: Math.max(0, limit - used) };
}

/** The user's default (oldest) LinkedIn account: the browser the autopilot drives. */
export async function defaultAccount(userId: string) {
  return prisma.linkedInAccount.findFirst({
    where: { userId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, timezone: true, workingDays: true, workingHours: true, companyWorkspaceActive: true },
  });
}

/** Campaigns that drive the default account's browser (its own + legacy unassigned ones). */
function defaultAccountCampaigns(userId: string, accountId: string | null) {
  return accountId
    ? { OR: [{ accountId }, { accountId: null, userId }] }
    : { accountId: null, userId };
}

/**
 * Likes used today on the account that `campaign` drives. Feed likes only exist on the user's
 * default account, so they count only when that is the account in question.
 */
export async function likeBudget(opts: {
  userId: string;
  /** null = the user's default account. */
  accountId?: string | null;
  timezone?: string | null;
  now?: Date;
}): Promise<LikeBudget> {
  const now = opts.now ?? new Date();
  const fallback = await defaultAccount(opts.userId);
  const isDefault = !opts.accountId || opts.accountId === fallback?.id;
  const timezone = opts.timezone || (isDefault ? fallback?.timezone : null) || 'UTC';
  const { start, end } = dayBoundsInTimezone(now, timezone);
  const campaignScope = isDefault
    ? defaultAccountCampaigns(opts.userId, fallback?.id ?? null)
    : { accountId: opts.accountId };
  const [warmUp, feed, settings] = await Promise.all([
    prisma.campaignProspect.count({ where: { warmUpResult: 'LIKED', warmedAt: { gte: start, lt: end }, campaign: campaignScope } }),
    isDefault ? prisma.engagedPost.count({ where: { userId: opts.userId, likedAt: { gte: start, lt: end } } }) : Promise.resolve(0),
    prisma.engagementSettings.findUnique({ where: { userId: opts.userId }, select: { dailyLikeLimit: true } }),
  ]);
  const limit = effectiveLikeLimit(isDefault ? settings?.dailyLikeLimit : null);
  return { ...budget(warmUp + feed, limit), warmUp, feed };
}

export async function commentBudget(userId: string, settings: { dailyCommentLimit: number; feedCommentMode: string }, timezone: string, now = new Date()) {
  const { start, end } = dayBoundsInTimezone(now, timezone);
  const [posted, drafted] = await Promise.all([
    prisma.commentSuggestion.count({ where: { userId, kind: 'OUTBOUND', status: 'REPLIED', sentAt: { gte: start, lt: end } } }),
    prisma.commentSuggestion.count({ where: { userId, kind: 'OUTBOUND', createdAt: { gte: start, lt: end } } }),
  ]);
  const limit = effectiveCommentLimit(settings.dailyCommentLimit, settings.feedCommentMode);
  return { posted: budget(posted, limit), drafted: budget(drafted, limit) };
}

export async function reengageBudget(userId: string, settings: { dailyReengageLimit: number; reengageMode: string }, timezone: string, now = new Date()) {
  const { start, end } = dayBoundsInTimezone(now, timezone);
  const [sent, drafted] = await Promise.all([
    prisma.reengagementContact.count({ where: { userId, contactedAt: { gte: start, lt: end } } }),
    prisma.suggestedReply.count({ where: { userId, kind: 'REENGAGE', createdAt: { gte: start, lt: end } } }),
  ]);
  const limit = effectiveReengageLimit(settings.dailyReengageLimit, settings.reengageMode);
  return { sent: budget(sent, limit), drafted: budget(drafted, limit) };
}
