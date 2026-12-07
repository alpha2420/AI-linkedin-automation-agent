// Brings comments on the user's own recent LinkedIn posts into the Inbox, each with an AI-drafted
// reply. Read-only on LinkedIn: nothing is posted here. Replies are sent later, one by one, from
// the Inbox (threaded under the comment, see linkedin/commentThread.ts).

import prisma from '../db';
import { launchBrowser } from './automation';
import { withPage } from './withPage';
import { suggestCommentReply } from './ai/service';
import { isCheckpointUrl } from './linkedin/analyzer';
import { normalizeForMatch } from './linkedin/commentThread';

export interface ScrapedComment {
  author: string;
  headline: string;
  profileUrl: string | null;
  text: string;
  /** Written by the post author (the user). */
  byAuthor: boolean;
  /** The user already replied under it. */
  answered: boolean;
}

export interface SyncResult { posts: number; found: number; added: number }

const lastSync = new Map<string, number>();
/** How often the Co-Pilot sweep re-reads comments. A manual "Check now" ignores this. */
export const COMMENT_SYNC_EVERY_MS = 2 * 60 * 60 * 1000;

export function commentSyncDue(userId: string, now = Date.now()): boolean {
  const last = lastSync.get(userId);
  return !last || now - last >= COMMENT_SYNC_EVERY_MS;
}

/** Same comment = same post, same person, same opening words (LinkedIn may truncate the rest). */
export function commentKey(postUrl: string, author: string, text: string): string {
  return `${postUrl}|${normalizeForMatch(author)}|${normalizeForMatch(text).slice(0, 80)}`;
}

/** Comments that still need the user: not their own, not already answered, not seen before. */
export function newComments(scraped: ScrapedComment[], postUrl: string, known: Set<string>): ScrapedComment[] {
  const seen = new Set<string>();
  return scraped.filter((c) => {
    if (c.byAuthor || c.answered || !c.author || !c.text.trim()) return false;
    const key = commentKey(postUrl, c.author, c.text);
    if (known.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function postUrlFromUrn(urn: string): string {
  return `https://www.linkedin.com/feed/update/${urn}/`;
}

async function readOwnPostUrns(page: any, maxPosts: number): Promise<string[]> {
  await page.goto('https://www.linkedin.com/in/me/', { waitUntil: 'domcontentloaded' });
  if (isCheckpointUrl(page.url())) throw new Error('LinkedIn CAPTCHA triggered. Manual intervention required.');
  const profile = page.url().split('?')[0].replace(/\/+$/, '');
  if (!/\/in\/[^/]+$/.test(profile) || profile.endsWith('/in/me')) throw new Error('Could not open your LinkedIn profile. Check that LinkedIn is signed in.');

  await page.goto(`${profile}/recent-activity/all/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-urn^="urn:li:activity:"]', { timeout: 15000 }).catch(() => {});
  return page.evaluate((max: number) => {
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll('[data-urn^="urn:li:activity:"]')) as HTMLElement[]) {
      const urn = el.getAttribute('data-urn') || '';
      // Skip reposts of other people's posts: comments there are not on the user's post.
      const header = (el.querySelector('.update-components-header, [class*="header__text"]')?.textContent || '').toLowerCase();
      if (header.includes('reposted') || header.includes('commented') || header.includes('likes this')) continue;
      if (urn && !out.includes(urn)) out.push(urn);
      if (out.length >= max) break;
    }
    return out;
  }, maxPosts);
}

async function readPostComments(page: any, postUrl: string): Promise<ScrapedComment[]> {
  await page.goto(postUrl, { waitUntil: 'domcontentloaded' });
  if (isCheckpointUrl(page.url())) throw new Error('LinkedIn CAPTCHA triggered. Manual intervention required.');
  await page.waitForSelector('article.comments-comment-entity, article.comments-comment-item', { timeout: 10000 }).catch(() => {});

  // Load a few more pages of comments, gently.
  for (let i = 0; i < 3; i++) {
    const more = await page.evaluate(() => {
      const btn = (Array.from(document.querySelectorAll('button')) as HTMLElement[]).find((b) =>
        b.className.includes('load-more-comments') || /^(load|show) more comments/i.test((b.textContent || '').trim()));
      if (!btn) return false;
      btn.scrollIntoView({ block: 'center' });
      btn.click();
      return true;
    });
    if (!more) break;
    await new Promise((r) => setTimeout(r, 1500 + Math.random() * 1000));
  }

  return page.evaluate(() => {
    const isAuthorBadge = (el: Element) =>
      Array.from(el.querySelectorAll('[class*="badge"], [class*="author"], span')).some((s) => (s.textContent || '').trim() === 'Author');
    const all = Array.from(document.querySelectorAll('article.comments-comment-entity, article.comments-comment-item, article[data-id^="urn:li:comment"]')) as HTMLElement[];
    // Top-level comments only: a reply is an article nested inside another comment's article.
    const top = all.filter((el) => !el.parentElement?.closest('article.comments-comment-entity, article.comments-comment-item, article[data-id^="urn:li:comment"]'));
    return top.map((el) => {
      const meta = el.querySelector('.comments-comment-meta__description-title, .comments-post-meta__name-text, [class*="comment-meta__description-title"], [class*="post-meta__name"]');
      const sub = el.querySelector('.comments-comment-meta__description-subtitle, .comments-post-meta__headline, [class*="description-subtitle"], [class*="post-meta__headline"]');
      const link = el.querySelector('a[href*="/in/"]') as HTMLAnchorElement | null;
      const body = el.querySelector('.comments-comment-item__main-content, .comments-comment-entity__content, [class*="comment-item__main-content"], .update-components-text');
      const ownBlock = el.querySelector('.comments-comment-meta, .comments-post-meta, [class*="comment-meta"]') || el;
      const replies = Array.from(el.querySelectorAll('article')).filter((a) => a !== el);
      return {
        author: (meta?.textContent || '').replace(/\s+/g, ' ').trim(),
        headline: (sub?.textContent || '').replace(/\s+/g, ' ').trim(),
        profileUrl: link ? link.href.split('?')[0] : null,
        text: (body?.textContent || '').replace(/\s+/g, ' ').replace(/…\s*(see more|more)$/i, '').trim(),
        byAuthor: isAuthorBadge(ownBlock),
        answered: replies.some((r) => isAuthorBadge(r)),
      };
    });
  });
}

/**
 * Reads comments on the user's most recent posts and saves a PENDING draft for each new one.
 * Must run in the worker (it drives the user's browser); callers hold the account lock.
 */
export async function syncPostComments(userId: string, opts: { maxPosts?: number; maxNew?: number } = {}): Promise<SyncResult> {
  const maxPosts = opts.maxPosts ?? 3;
  const maxNew = opts.maxNew ?? 15;
  const browser = await launchBrowser(userId);
  const memory = (await prisma.aIMemory.findUnique({ where: { userId } })) || {};

  const result = await withPage(browser, async (page: any) => {
    const urns = await readOwnPostUrns(page, maxPosts);
    let found = 0;
    let added = 0;
    for (const urn of urns) {
      if (added >= maxNew) break;
      const postUrl = postUrlFromUrn(urn);
      const scraped = await readPostComments(page, postUrl);
      found += scraped.length;
      const existing = await prisma.commentSuggestion.findMany({ where: { userId, postUrl }, select: { commenterName: true, commentText: true } });
      const known = new Set(existing.map((e) => commentKey(postUrl, e.commenterName, e.commentText)));
      for (const c of newComments(scraped, postUrl, known)) {
        if (added >= maxNew) break;
        try {
          const ai = await suggestCommentReply(memory, c.author, c.text);
          await prisma.commentSuggestion.create({
            data: {
              userId, postUrl, commenterName: c.author.slice(0, 200), commentText: c.text.slice(0, 5000),
              sentiment: ai.sentiment, suggestedReply: ai.replyText, status: 'PENDING',
              isHighValue: ai.isHighValue, company: ai.company || null, role: ai.role || c.headline.slice(0, 200) || null,
              explanation: ai.explanation || null,
            },
          });
          added++;
        } catch (e: any) {
          console.error(`[CommentSync] Could not draft a reply for one comment: ${e?.message || e}`);
        }
      }
      await new Promise((r) => setTimeout(r, 2000 + Math.random() * 2000));
    }
    return { posts: urns.length, found, added };
  });

  lastSync.set(userId, Date.now());
  console.log(`[CommentSync] user ${userId}: ${result.posts} posts, ${result.found} comments seen, ${result.added} new.`);
  return result;
}
