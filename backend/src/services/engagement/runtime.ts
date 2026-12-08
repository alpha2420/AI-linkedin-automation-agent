// Wires the engagement runs to the real browser, AI and send paths. Tests inject fakes instead.

import prisma from '../../db';
import { getBrowserStatus, launchBrowser, sendSuggestedReply } from '../automation';
import { withPage } from '../withPage';
import { isGeminiConfigured } from '../ai/client';
import { assessReengagementFit, scorePostRelevance, writeOutboundComment, writeReengagementMessage } from '../ai/engagementAi';
import {
  collectHomeFeed, collectSearch, likePost, openThread, postTopLevelComment, readOwnName, readProfile, readThreadList,
  EngagementBlockedError,
} from './linkedinEngagement';
import { runFeedEngagement, recordCommentOutcome, type FeedDeps } from './feedEngagement';
import { runReengagement, type ReengageDeps } from './reengagement';
import { commentBudget, defaultAccount } from './budget';
import { getSettingsRow } from './settings';
import { pauseEngagement } from './state';

const sleep = (min: number, max: number) => new Promise<void>((r) => setTimeout(r, min + Math.random() * (max - min)));

export async function browserIsRunning(userId: string): Promise<boolean> {
  const status: any = await getBrowserStatus(userId).catch(() => null);
  return status?.status === 'RUNNING';
}

export const realFeedDeps: FeedDeps = {
  browserRunning: browserIsRunning,
  async withBrowser(userId, fn) {
    const browser = await launchBrowser(userId);
    return withPage(browser, (page: any) => fn({
      ownName: async () => {
        await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded', timeout: 45_000 });
        return readOwnName(page);
      },
      homeFeed: (max) => collectHomeFeed(page, max),
      search: (kw, max) => collectSearch(page, kw, max),
      like: (item) => likePost(page, item),
      comment: (url, text, ownName) => postTopLevelComment(page, url, text, ownName),
    }));
  },
  aiConfigured: isGeminiConfigured,
  score: scorePostRelevance,
  writeComment: writeOutboundComment,
  sleep,
  now: () => new Date(),
};

export const realReengageDeps: ReengageDeps = {
  browserRunning: browserIsRunning,
  async withBrowser(userId, fn) {
    const browser = await launchBrowser(userId);
    return withPage(browser, (page: any) => fn({
      threadList: (limit) => readThreadList(page, limit),
      openThread: (url) => openThread(page, url),
      profile: (url) => readProfile(page, url),
    }));
  },
  aiConfigured: isGeminiConfigured,
  assessFit: assessReengagementFit,
  writeMessage: writeReengagementMessage,
  sendDraft: (draftId) => sendSuggestedReply(draftId),
  sleep,
  now: () => new Date(),
};

export const runFeedNow = (userId: string, opts: { manual?: boolean } = {}) => runFeedEngagement(userId, opts, realFeedDeps);
export const runReengageNow = (userId: string, opts: { manual?: boolean } = {}) => runReengagement(userId, opts, realReengageDeps);

/** Is there room today to post one more outbound comment? */
export async function outboundCommentAllowed(userId: string): Promise<boolean> {
  const settings = await getSettingsRow(userId);
  const tz = (await defaultAccount(userId))?.timezone || 'UTC';
  return (await commentBudget(userId, settings, tz)).posted.remaining > 0;
}

/**
 * Posts one approved OUTBOUND comment (the row must already be PROCESSING). Never retried
 * automatically; the result is written to the row.
 */
export async function sendOutboundComment(commentId: string, overrideText?: string): Promise<{ posted: boolean; outcome: string }> {
  const c = await prisma.commentSuggestion.findUnique({ where: { id: commentId } });
  if (!c) throw new Error(`Comment ${commentId} not found.`);
  if (c.kind !== 'OUTBOUND' || !c.postUrl) throw new Error('Not an outbound comment draft.');
  const text = (overrideText ?? c.suggestedReply).trim();
  if (overrideText !== undefined && overrideText !== c.suggestedReply) {
    await prisma.commentSuggestion.update({ where: { id: commentId }, data: { suggestedReply: text } });
  }
  const browser = await launchBrowser(c.userId);
  try {
    const outcome = await withPage(browser, async (page: any) => {
      await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded', timeout: 45_000 });
      const ownName = await readOwnName(page);
      return postTopLevelComment(page, c.postUrl!, text, ownName);
    });
    return { posted: await recordCommentOutcome(commentId, c.engagedPostId, outcome, new Date()), outcome };
  } catch (err) {
    if (err instanceof EngagementBlockedError) {
      const tz = (await defaultAccount(c.userId))?.timezone || 'UTC';
      await pauseEngagement(c.userId, err.kind, tz);
    }
    throw err;
  }
}
