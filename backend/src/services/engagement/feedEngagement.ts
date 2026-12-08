// Feed engagement run: read posts (home feed + rotated keyword searches), score them against
// About you, like the relevant ones and draft (or, opted in, post) a comment on the best ones.
// Every post is claimed in EngagedPost (unique per user + post) BEFORE any click, so a post is
// never liked or commented on twice, even across runs or overlapping jobs.
// The caller holds the account lock.

import prisma from '../../db';
import type { MemoryContext } from '../ai/prompts';
import { scorePostRelevance, writeOutboundComment } from '../ai/engagementAi';
import type { LikeOutcome } from '../linkedin/likeCard';
import { normalizeForMatch } from '../linkedin/commentThread';
import { commentBudget, defaultAccount, likeBudget } from './budget';
import { getSettingsRow, parseList, profileReadiness } from './settings';
import { isPaused, pauseEngagement } from './state';
import { decideFeedAction, prefilterFeed, rotateKeywords, type FeedItem, type Relevance, type SkipReason } from './rules';
import { EngagementBlockedError, type CommentOutcome } from './linkedinEngagement';

export const PER_RUN = { likes: 8, comments: 3, keywords: 3, homeItems: 30, searchItems: 10, scoreCalls: 4, commentWrites: 3 } as const;
export const MAX_CONSECUTIVE_FAILURES = 3;
export const LAYOUT_ABORT_MESSAGE = 'Engagement paused this run: LinkedIn layout may have changed — run the health check.';

export interface FeedBrowser {
  ownName(): Promise<string | null>;
  homeFeed(max: number): Promise<FeedItem[]>;
  search(keyword: string, max: number): Promise<FeedItem[]>;
  like(item: FeedItem): Promise<LikeOutcome>;
  comment(postUrl: string, text: string, ownName: string | null): Promise<CommentOutcome>;
}

export interface FeedDeps {
  browserRunning(userId: string): Promise<boolean>;
  withBrowser<T>(userId: string, fn: (b: FeedBrowser) => Promise<T>): Promise<T>;
  aiConfigured(): boolean;
  score: typeof scorePostRelevance;
  writeComment: typeof writeOutboundComment;
  sleep(min: number, max: number): Promise<void>;
  now(): Date;
}

export interface FeedRunResult {
  ran: boolean;
  reason?: string;
  read: number;
  liked: number;
  drafted: number;
  posted: number;
  skipped: number;
  failed: number;
  aborted?: string;
}

const emptyResult = (): FeedRunResult => ({ ran: false, read: 0, liked: 0, drafted: 0, posted: 0, skipped: 0, failed: 0 });

function cleanMemory(m: any): MemoryContext {
  return Object.fromEntries(Object.entries(m || {}).map(([k, v]) => [k, v === null ? undefined : v])) as MemoryContext;
}

function postRow(userId: string, item: FeedItem) {
  return {
    userId,
    postUrn: item.urn,
    postUrl: item.url,
    authorName: item.authorName.slice(0, 200) || 'Unknown',
    authorUrl: item.authorUrl,
    authorHeadline: item.authorHeadline?.slice(0, 300) ?? null,
    excerpt: item.text.slice(0, 500),
    source: item.source.slice(0, 120),
  };
}

const SKIP_TEXT: Record<SkipReason, string> = {
  LOW_RELEVANCE: 'Not relevant enough to your business.',
  COMPETITOR: 'Competitor — never engaged.',
  AVOID_TOPIC: 'Touches a topic you avoid.',
  TOO_OLD: 'Older than your post age limit.',
  OWN_POST: 'Your own post.',
  PROMOTED: 'Promoted post (ad).',
  DUPLICATE: 'Already handled.',
  BUDGET: 'Daily limit reached.',
  NO_TEXT: 'No text to judge.',
  IN_CONVERSATION: 'You have a re-engagement message pending with this person.',
};

/**
 * Runs one feed-engagement pass. Returns what happened; never throws for LinkedIn problems
 * (they pause engagement instead). `manual` = the user clicked Run now (ignores the 3h spacing).
 */
export async function runFeedEngagement(userId: string, opts: { manual?: boolean } = {}, deps: FeedDeps): Promise<FeedRunResult> {
  const result = emptyResult();
  const now = deps.now();
  const settings = await getSettingsRow(userId);
  if (!settings.feedEnabled) return { ...result, reason: 'Feed engagement is off.' };
  if (isPaused(settings, now)) return { ...result, reason: settings.pauseReason || 'Engagement is paused.' };
  const memoryRow = await prisma.aIMemory.findUnique({ where: { userId } });
  if (!profileReadiness(memoryRow).profileReady) return { ...result, reason: 'Fill in About you first.' };
  if (!deps.aiConfigured()) return { ...result, reason: 'AI is not configured.' };
  if (!(await deps.browserRunning(userId))) return { ...result, reason: 'Start the browser first.' };

  const memory = cleanMemory(memoryRow);
  const account = await defaultAccount(userId);
  const tz = account?.timezone || 'UTC';
  const competitors = parseList(settings.competitors);
  const likes = await likeBudget({ userId, now });
  const comments = await commentBudget(userId, settings, tz, now);
  let likesLeft = settings.feedLikesEnabled ? Math.min(likes.remaining, PER_RUN.likes) : 0;
  let postsLeft = Math.min(comments.posted.remaining, PER_RUN.comments);
  let draftsLeft = Math.min(comments.drafted.remaining, PER_RUN.comments);
  let writesLeft: number = PER_RUN.commentWrites;
  let consecutiveFailures = 0;
  result.ran = true;

  const fail = () => { result.failed++; consecutiveFailures++; return consecutiveFailures >= MAX_CONSECUTIVE_FAILURES; };
  const ok = () => { consecutiveFailures = 0; };

  try {
    await deps.withBrowser(userId, async (b) => {
      const ownName = await b.ownName();

      // 1. Approved comments that waited for today's budget go first.
      const waiting = await prisma.commentSuggestion.findMany({
        where: { userId, kind: 'OUTBOUND', status: 'APPROVED' }, orderBy: { createdAt: 'asc' }, take: postsLeft,
      });
      for (const c of waiting) {
        if (postsLeft <= 0) break;
        const claimed = await prisma.commentSuggestion.updateMany({ where: { id: c.id, status: 'APPROVED' }, data: { status: 'PROCESSING' } });
        if (claimed.count !== 1) continue;
        if (!c.postUrl) { await recordCommentOutcome(c.id, c.engagedPostId, 'NO_BOX', deps.now()); continue; }
        const outcome = await b.comment(c.postUrl, c.suggestedReply, ownName);
        if (await recordCommentOutcome(c.id, c.engagedPostId, outcome, deps.now())) { result.posted++; postsLeft--; ok(); }
        else if (outcome !== 'ALREADY_COMMENTED' && fail()) { result.aborted = LAYOUT_ABORT_MESSAGE; return; }
        await deps.sleep(120_000, 300_000);
      }

      // 2. Read posts.
      const items: FeedItem[] = [];
      if (settings.feedUseHomeFeed) items.push(...(await b.homeFeed(PER_RUN.homeItems)));
      const keywords = parseList(settings.feedKeywords).slice(0, 10);
      const { picked, nextCursor } = rotateKeywords(keywords, settings.keywordCursor, PER_RUN.keywords);
      for (const kw of picked) {
        await deps.sleep(4000, 9000);
        items.push(...(await b.search(kw, PER_RUN.searchItems)));
      }
      if (picked.length) await prisma.engagementSettings.updateMany({ where: { userId }, data: { keywordCursor: nextCursor } });
      result.read = items.length;

      const urns = [...new Set(items.map((i) => i.urn))];
      const known = new Set((await prisma.engagedPost.findMany({ where: { userId, postUrn: { in: urns } }, select: { postUrn: true } })).map((r) => r.postUrn));
      const { candidates, skipped } = prefilterFeed(items, { knownUrns: known, ownName, maxPostAgeDays: settings.maxPostAgeDays });
      for (const s of skipped) await recordSkip(userId, s.item, s.reason, null);
      result.skipped += skipped.length;

      // People with a re-engagement message waiting: leave their posts alone for now.
      const pendingPeople = new Set((await prisma.suggestedReply.findMany({
        where: { userId, kind: 'REENGAGE', status: { in: ['PENDING', 'APPROVED', 'PROCESSING'] } }, select: { senderName: true },
      })).map((r) => normalizeForMatch(r.senderName)));

      // 3. Score.
      const scores = candidates.length
        ? await deps.score(memory, competitors, candidates.map((c) => ({ id: c.urn, authorName: c.authorName, authorHeadline: c.authorHeadline, text: c.text })), { maxCalls: PER_RUN.scoreCalls })
        : new Map<string, Relevance>();
      const scored = candidates.filter((c) => scores.has(c.urn)).sort((a, b2) => scores.get(b2.urn)!.score - scores.get(a.urn)!.score);

      // 4. Act, best first.
      for (const item of scored) {
        const rel = scores.get(item.urn)!;
        if (pendingPeople.has(normalizeForMatch(item.authorName))) { await recordSkip(userId, item, 'IN_CONVERSATION', rel); result.skipped++; continue; }
        const commentsLeft = settings.feedCommentMode === 'AUTO' ? Math.min(postsLeft, writesLeft) : Math.min(draftsLeft, writesLeft);
        const decision = decideFeedAction(item, rel, {
          minRelevance: settings.minRelevance, likesEnabled: settings.feedLikesEnabled, commentMode: settings.feedCommentMode,
          likesLeft, commentsLeft, competitors, avoidTopics: memory.avoidTopics,
        });
        if (decision.action === 'SKIP') { await recordSkip(userId, item, decision.reason, rel); result.skipped++; continue; }

        // Claim the post before touching it.
        const claim = await prisma.engagedPost.create({
          data: { ...postRow(userId, item), relevance: rel.score, reason: rel.reason, topicMatch: rel.topicMatch, action: 'PENDING' },
        }).catch(() => null);
        if (!claim) continue; // handled by another run meanwhile

        let action = item.likePressed ? 'ALREADY_LIKED' : 'SKIPPED';
        let reason = rel.reason;
        let likedAt: Date | null = null;

        if (decision.like) {
          const outcome = await b.like(item);
          if (outcome === 'LIKED') { action = 'LIKED'; likedAt = deps.now(); likesLeft--; result.liked++; ok(); }
          else if (outcome === 'ALREADY_LIKED') { action = 'ALREADY_LIKED'; ok(); }
          else {
            action = 'FAILED'; reason = outcome === 'NO_BUTTON' ? 'Like button not found.' : 'Clicked Like but LinkedIn did not confirm it.';
            await prisma.engagedPost.update({ where: { id: claim.id }, data: { action, reason } });
            if (fail()) { result.aborted = LAYOUT_ABORT_MESSAGE; return; }
            continue;
          }
          await prisma.engagedPost.update({ where: { id: claim.id }, data: { action, likedAt } });
        }

        if (decision.comment) {
          const existing = await prisma.commentSuggestion.count({ where: { userId, kind: 'OUTBOUND', OR: [{ postUrl: item.url }, { engagedPostId: claim.id }] } });
          if (!existing) {
            writesLeft--;
            const draft = await deps.writeComment(memory, item);
            if (!draft.text) {
              reason = `Comment draft failed checks (${draft.problems.join(', ') || 'no text'}).`;
            } else if (settings.feedCommentMode === 'AUTO') {
              const row = await prisma.commentSuggestion.create({ data: outboundRow(userId, item, rel, claim.id, draft.text, 'PROCESSING') });
              await deps.sleep(5000, 15_000);
              const outcome = await b.comment(item.url, draft.text, ownName);
              if (await recordCommentOutcome(row.id, claim.id, outcome, deps.now())) { action = 'COMMENT_POSTED'; postsLeft--; result.posted++; ok(); }
              else if (outcome === 'ALREADY_COMMENTED') { reason = 'You had already commented on this post.'; }
              else {
                action = 'FAILED'; reason = 'Comment may not have posted — check the post.';
                await prisma.engagedPost.update({ where: { id: claim.id }, data: { action, reason } });
                if (fail()) { result.aborted = LAYOUT_ABORT_MESSAGE; return; }
                continue;
              }
            } else {
              await prisma.commentSuggestion.create({ data: outboundRow(userId, item, rel, claim.id, draft.text, 'PENDING') });
              action = 'COMMENT_DRAFTED'; draftsLeft--; result.drafted++;
            }
          }
        }

        await prisma.engagedPost.update({ where: { id: claim.id }, data: { action, reason, ...(likedAt ? { likedAt } : {}) } });
        await deps.sleep(decision.comment ? 120_000 : 25_000, decision.comment ? 300_000 : 90_000);
      }
    });
  } catch (err) {
    if (err instanceof EngagementBlockedError) {
      await pauseEngagement(userId, err.kind, tz, deps.now());
      result.aborted = err.message;
    } else {
      throw err;
    }
  } finally {
    await prisma.engagementSettings.updateMany({ where: { userId }, data: { lastFeedRunAt: deps.now() } });
  }
  if (result.aborted) console.warn(`[Engagement] Feed run for ${userId} stopped: ${result.aborted}`);
  return result;
}

function outboundRow(userId: string, item: FeedItem, rel: Relevance, engagedPostId: string, text: string, status: string) {
  return {
    userId,
    kind: 'OUTBOUND',
    engagedPostId,
    commenterName: item.authorName || 'Unknown',
    commentText: item.text.slice(0, 500),
    suggestedReply: text,
    postUrl: item.url,
    explanation: rel.reason || null,
    sentiment: 'Neutral',
    status,
  };
}

async function recordSkip(userId: string, item: FeedItem, reason: SkipReason, rel: Relevance | null) {
  await prisma.engagedPost.create({
    data: { ...postRow(userId, item), action: 'SKIPPED', skipReason: reason, relevance: rel?.score ?? null, reason: rel?.reason ? `${SKIP_TEXT[reason]} ${rel.reason}` : SKIP_TEXT[reason], topicMatch: rel?.topicMatch ?? null },
  }).catch(() => {}); // already recorded
}

/** Bookkeeping after a comment attempt. true = posted. Never re-queued automatically. */
export async function recordCommentOutcome(commentId: string, engagedPostId: string | null, outcome: CommentOutcome, now: Date): Promise<boolean> {
  if (outcome === 'POSTED') {
    await prisma.commentSuggestion.update({ where: { id: commentId }, data: { status: 'REPLIED', sentAt: now } });
    if (engagedPostId) await prisma.engagedPost.updateMany({ where: { id: engagedPostId }, data: { action: 'COMMENT_POSTED' } });
    return true;
  }
  if (outcome === 'ALREADY_COMMENTED') {
    await prisma.commentSuggestion.update({ where: { id: commentId }, data: { status: 'REJECTED', explanation: 'You had already commented on this post — nothing was posted.' } });
    return false;
  }
  await prisma.commentSuggestion.update({
    where: { id: commentId },
    data: { status: 'FAILED', explanation: outcome === 'NO_BOX' ? 'The comment box was not found — nothing was posted.' : 'Comment may not have posted — check the post before trying again.' },
  });
  return false;
}

