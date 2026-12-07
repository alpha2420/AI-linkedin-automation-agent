// Reads views, reactions, comments and reposts of the user's recent LinkedIn posts and saves
// them on the matching published posts. Read-only on LinkedIn. Runs in the worker; the caller
// holds the account lock.

import prisma from '../db';
import { launchBrowser } from './automation';
import { withPage } from './withPage';
import { isCheckpointUrl } from './linkedin/analyzer';
import { isOtherPersonActivity, matchPublishedPost, readPostCounts } from './linkedin/engagement';

export interface PostStatsResult { seen: number; updated: number }

const lastSync = new Map<string, number>();
/** How often the Co-Pilot sweep refreshes post numbers. "Refresh numbers" ignores this. */
export const POST_STATS_EVERY_MS = 6 * 60 * 60 * 1000;

export function postStatsDue(userId: string, now = Date.now()): boolean {
  const last = lastSync.get(userId);
  return !last || now - last >= POST_STATS_EVERY_MS;
}

export async function syncPostStats(userId: string, opts: { maxPosts?: number } = {}): Promise<PostStatsResult> {
  const maxPosts = opts.maxPosts ?? 20;
  const published = await prisma.scheduledPost.findMany({
    where: { userId, status: 'PUBLISHED' },
    orderBy: [{ publishedAt: 'desc' }, { updatedAt: 'desc' }],
    take: 60,
    select: { id: true, content: true, linkedinUrn: true },
  });
  if (!published.length) {
    lastSync.set(userId, Date.now());
    return { seen: 0, updated: 0 };
  }

  const browser = await launchBrowser(userId);
  const feed = await withPage(browser, async (page: any) => {
    await page.goto('https://www.linkedin.com/in/me/', { waitUntil: 'domcontentloaded', timeout: 45_000 });
    if (isCheckpointUrl(page.url())) throw new Error('LinkedIn CAPTCHA triggered. Manual intervention required.');
    const profile = page.url().split('?')[0].replace(/\/+$/, '');
    if (!/\/in\/[^/]+$/.test(profile) || profile.endsWith('/in/me')) throw new Error('Could not open your LinkedIn profile. Check that LinkedIn is signed in.');
    await page.goto(`${profile}/recent-activity/all/`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await page.waitForSelector('[data-urn^="urn:li:activity:"]', { timeout: 15_000 }).catch(() => {});
    // Scroll a little so more than the first few posts load.
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => window.scrollBy({ top: 1400, behavior: 'smooth' })).catch(() => {});
      await new Promise((r) => setTimeout(r, 1800 + Math.random() * 1200));
    }
    return page.evaluate((max: number) => {
      const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
      const out: { urn: string; header: string; text: string; social: string; reactions: string }[] = [];
      for (const el of Array.from(document.querySelectorAll('[data-urn^="urn:li:activity:"]')) as HTMLElement[]) {
        const urn = el.getAttribute('data-urn') || '';
        if (!urn || out.some((o) => o.urn === urn)) continue;
        const socialEls = Array.from(el.querySelectorAll('.social-details-social-counts, .social-details-social-counts [aria-label], .ca-entry-point, [class*="analytics-entry-point"], a[href*="analytics"]')) as HTMLElement[];
        const social = socialEls.map((s) => `${clean(s.getAttribute('aria-label'))} ${clean(s.textContent)}`).join(' | ');
        out.push({
          urn,
          header: clean(el.querySelector('.update-components-header, [class*="header__text"]')?.textContent),
          text: clean(el.querySelector('.update-components-text, .feed-shared-update-v2__description, [class*="commentary"]')?.textContent),
          social,
          reactions: clean(el.querySelector('.social-details-social-counts__reactions-count')?.textContent),
        });
        if (out.length >= max) break;
      }
      return out;
    }, maxPosts);
  });

  let updated = 0;
  const taken = new Set<string>();
  for (const item of feed) {
    if (isOtherPersonActivity(item.header)) continue;
    const postId = matchPublishedPost(item.urn, item.text, published, taken);
    if (!postId) continue;
    taken.add(postId);
    const counts = readPostCounts(item.social, item.reactions);
    await prisma.scheduledPost.update({
      where: { id: postId },
      data: {
        linkedinUrn: item.urn,
        statsSyncedAt: new Date(),
        // Only numbers LinkedIn actually showed; a hidden counter keeps the last known value.
        ...(counts.impressions !== null ? { impressions: counts.impressions } : {}),
        ...(counts.reactions !== null ? { likes: counts.reactions } : {}),
        ...(counts.comments !== null ? { comments: counts.comments } : {}),
        ...(counts.reposts !== null ? { shares: counts.reposts } : {}),
      },
    });
    updated++;
  }

  lastSync.set(userId, Date.now());
  console.log(`[PostStats] user ${userId}: ${feed.length} posts read on LinkedIn, ${updated} matched and updated.`);
  return { seen: feed.length, updated };
}
