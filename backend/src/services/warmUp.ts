// Campaign warm-up: before the invite, visit the person's profile like a human would and like
// their latest post (if it is recent). The invite follows a day later, when the name already
// looks familiar. Never comments, never messages, never clicks Connect.
// Runs in the worker; the caller holds the account lock.

import prisma from '../db';
import { launchBrowser } from './automation';
import { withPage } from './withPage';
import { isCheckpointUrl } from './linkedin/analyzer';
import { isAuthWallUrl } from './linkedin/outreachSafety';
import { normalizeLinkedinProfileUrl } from './linkedinProfileUrl';
import { LIKE_BUTTON_SELECTOR, likeCard } from './linkedin/likeCard';
import { WARMUP_MAX_POST_AGE_DAYS, isOtherPersonActivity, postAgeDays } from './linkedin/engagement';

export type WarmUpResult = 'LIKED' | 'ALREADY_LIKED' | 'VISITED' | 'NO_RECENT_POST' | 'UNAVAILABLE';

export interface WarmUpOutcome { result: WarmUpResult; detail: string }

/** LinkedIn stopped us (CAPTCHA or signed out): the campaign must pause, not carry on. */
export class WarmUpBlockedError extends Error {
  constructor(public code: 'CAPTCHA_TRIGGERED' | 'SESSION_LOGGED_OUT', message: string) {
    super(message);
  }
}

const pause = (min: number, max: number) => new Promise((r) => setTimeout(r, min + Math.random() * (max - min)));

function assertNotBlocked(url: string) {
  if (isCheckpointUrl(url)) throw new WarmUpBlockedError('CAPTCHA_TRIGGERED', 'LinkedIn asked for a security check during the warm-up visit.');
  if (isAuthWallUrl(url)) throw new WarmUpBlockedError('SESSION_LOGGED_OUT', 'LinkedIn is signed out in this browser.');
}

export async function warmUpProspect(prospectId: string, opts: { allowLike: boolean }): Promise<WarmUpOutcome> {
  const prospect = await prisma.campaignProspect.findUnique({ where: { id: prospectId }, include: { campaign: true } });
  if (!prospect) throw new Error('Prospect not found.');
  const profileUrl = normalizeLinkedinProfileUrl(prospect.linkedinUrl);
  if (!profileUrl || /\/(company|school|groups)\//.test(profileUrl)) {
    return { result: 'UNAVAILABLE', detail: 'Not a personal LinkedIn profile.' };
  }

  const browser = await launchBrowser(prospect.campaign.userId, prospect.campaign.accountId || undefined);
  return withPage(browser, async (page: any) => {
    // 1. Visit the profile and read it for a few seconds.
    await page.goto(profileUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    assertNotBlocked(page.url());
    const found = await page.waitForSelector('main h1', { timeout: 15_000 }).then(() => true).catch(() => false);
    if (!found || /\/404\/?|unavailable/.test(page.url())) {
      return { result: 'UNAVAILABLE', detail: 'The profile could not be opened (removed, private, or the link is wrong).' };
    }
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => window.scrollBy({ top: 300 + Math.random() * 400, behavior: 'smooth' })).catch(() => {});
      await pause(1500, 3500);
    }
    const canonical = page.url().split('?')[0].replace(/\/+$/, '');

    if (!opts.allowLike) {
      return { result: 'VISITED', detail: 'Visited the profile. No like today: the daily like limit for this account is reached.' };
    }

    // 2. Their own latest post, from their activity page.
    await pause(1500, 3000);
    await page.goto(`${canonical}/recent-activity/all/`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    assertNotBlocked(page.url());
    await page.waitForSelector('[data-urn^="urn:li:activity:"]', { timeout: 12_000 }).catch(() => {});
    const items = await page.$$('[data-urn^="urn:li:activity:"]');
    for (const item of items.slice(0, 8)) {
      const info = await item.evaluate((el: HTMLElement, likeSelector: string) => {
        const text = (sel: string) => (el.querySelector(sel)?.textContent || '').replace(/\s+/g, ' ').trim();
        const like = el.querySelector(likeSelector) as HTMLButtonElement | null;
        return {
          header: text('.update-components-header, [class*="header__text"]'),
          age: text('.update-components-actor__sub-description, [class*="actor__sub-description"]'),
          hasLike: !!like,
          pressed: like?.getAttribute('aria-pressed') === 'true',
        };
      }, LIKE_BUTTON_SELECTOR);
      if (isOtherPersonActivity(info.header)) continue; // something they reacted to, not their post
      const age = postAgeDays(info.age);
      if (age === null || age > WARMUP_MAX_POST_AGE_DAYS) {
        return { result: 'NO_RECENT_POST', detail: age === null ? 'Visited the profile. Could not tell how old their latest post is, so nothing was liked.' : `Visited the profile. Their latest post is ${age} days old, so nothing was liked.` };
      }
      if (!info.hasLike) return { result: 'VISITED', detail: 'Visited the profile. The Like button on their latest post was not found.' };
      if (info.pressed) return { result: 'ALREADY_LIKED', detail: 'Visited the profile. You had already liked their latest post.' };

      const outcome = await likeCard(item);
      if (outcome === 'ALREADY_LIKED') return { result: 'ALREADY_LIKED', detail: 'Visited the profile. You had already liked their latest post.' };
      if (outcome === 'NO_BUTTON') return { result: 'VISITED', detail: 'Visited the profile. The Like button on their latest post was not found.' };
      return outcome === 'LIKED'
        ? { result: 'LIKED', detail: `Visited the profile and liked their post from ${age === 0 ? 'today' : `${age} day${age === 1 ? '' : 's'} ago`}.` }
        : { result: 'VISITED', detail: 'Visited the profile. Clicked Like but LinkedIn did not confirm it.' };
    }
    return { result: 'NO_RECENT_POST', detail: 'Visited the profile. They have no posts of their own to like.' };
  });
}
