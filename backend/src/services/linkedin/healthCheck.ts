// LinkedIn health check: opens each LinkedIn page the automation depends on and reports whether
// the elements it needs are still there. READ-ONLY: it only navigates and reads the page. It
// never clicks Connect (LinkedIn sometimes sends an invite on that click), never types, never
// sends. Runs in the worker under the account lock, like every other browser job.

import prisma from '../../db';
import { launchBrowser } from '../automation';
import { withPage } from '../withPage';
import { isCheckpointUrl } from './analyzer';
import { isLoggedOutPage } from './recovery';
import { describeProxy } from '../accountProxy';
import { SEL as ENGAGE_SEL, contentSearchUrl, readCards, toFeedItem } from '../engagement/linkedinEngagement';
import { parseInboxTimestamp } from '../engagement/inboxTimestamps';

/** Pure: summary line for the feed/search reading checks. */
export function describeCards(found: number, usable: number, withLike: number): { status: CheckStatus; detail: string } {
  if (!found) return { status: 'warn', detail: 'No posts were found. LinkedIn may have changed this page.' };
  if (!usable) return { status: 'fail', detail: `${found} posts found, but none could be read (author, age or text missing).` };
  return { status: withLike ? 'ok' : 'warn', detail: `${usable} of ${found} posts read${withLike ? `, ${withLike} with a Like button` : ', but no Like button was recognised'}.` };
}

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'skipped';

export interface HealthCheckItem {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  /** What the automation uses this for, in plain words. */
  usedFor: string;
}

export interface HealthCheckReport {
  checkedAt: string;
  overall: CheckStatus;
  items: HealthCheckItem[];
}

/** Worst status wins: fail > warn > ok. Skipped checks don't count. */
export function overallStatus(items: Array<{ status: CheckStatus }>): CheckStatus {
  const s = items.map((i) => i.status);
  if (s.includes('fail')) return 'fail';
  if (s.includes('warn')) return 'warn';
  return s.includes('ok') ? 'ok' : 'skipped';
}

/** Profile top-card buttons → what the app can do with this person. */
export function describeTopCard(buttons: string[]): { status: CheckStatus; detail: string } {
  const has = (re: RegExp) => buttons.some((b) => re.test(b));
  const found: string[] = [];
  if (has(/^connect$|invite .+ to connect/)) found.push('Connect');
  if (has(/^pending$|withdraw|^invited$/)) found.push('Pending');
  if (has(/^message$|^message /)) found.push('Message');
  if (has(/^more$|more actions|more profile actions/)) found.push('More');
  if (has(/^follow$|^following$|^follow /)) found.push('Follow');
  if (!found.length) {
    return { status: 'fail', detail: 'No Connect, Message, Pending or More button was found in the profile header. LinkedIn may have changed the profile page.' };
  }
  const actionable = found.some((f) => f !== 'Follow');
  return {
    status: actionable ? 'ok' : 'warn',
    detail: actionable
      ? `Found: ${found.join(', ')}.`
      : 'Only Follow was found. The app needs Connect (often inside More) or Message.',
  };
}

export function normalizeProfileUrl(input: string | null | undefined): string | null {
  try {
    const u = new URL((input || '').trim());
    if (u.hostname !== 'linkedin.com' && !u.hostname.endsWith('.linkedin.com')) return null;
    const m = u.pathname.match(/^\/in\/([^/]+)\/?$/i);
    return m ? `https://www.linkedin.com/in/${m[1]}/` : null;
  } catch {
    return null;
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits for any of the selectors; returns how many matching elements there are. */
async function countAfterWait(page: any, selector: string, timeout = 12000): Promise<number> {
  await page.waitForSelector(selector, { timeout }).catch(() => {});
  return page.evaluate((sel: string) => document.querySelectorAll(sel).length, selector);
}

async function guard(page: any): Promise<string | null> {
  if (isCheckpointUrl(page.url())) return 'LinkedIn is showing a security check (CAPTCHA). Finish it in Settings → LinkedIn account.';
  if (await isLoggedOutPage(page).catch(() => false)) return 'LinkedIn is signed out. Sign in again in Settings → LinkedIn account.';
  return null;
}

export async function runLinkedInHealthCheck(userId: string, opts: { profileUrl?: string | null } = {}): Promise<HealthCheckReport> {
  const items: HealthCheckItem[] = [];
  const add = (item: HealthCheckItem) => items.push(item);

  const account = await prisma.linkedInAccount.findFirst({ where: { userId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  if (account) {
    const proxy = describeProxy(account);
    add({
      id: 'proxy', label: 'Proxy', usedFor: 'Where LinkedIn sees your account connecting from',
      status: proxy.source === 'none' ? 'warn' : proxy.passwordReadable ? 'ok' : 'fail',
      detail: proxy.source === 'account' ? `Own proxy set (${proxy.server}).${proxy.passwordReadable ? '' : ' Its saved password cannot be read: enter it again.'}`
        : proxy.source === 'server' ? 'Using the server-wide proxy.'
        : 'No proxy: LinkedIn sees the server\'s address. A residential proxy in your country lowers the risk of checks.',
    });
  }

  const browser = await launchBrowser(userId);
  await withPage(browser, async (page: any) => {
    const stopAll = (reason: string) => {
      for (const [id, label, usedFor] of REMAINING) {
        if (!items.some((i) => i.id === id)) add({ id, label, usedFor, status: 'skipped', detail: reason });
      }
    };

    // 1. Session
    await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await wait(2500);
    const blocked = await guard(page);
    if (blocked) {
      add({ id: 'session', label: 'Signed in to LinkedIn', usedFor: 'Everything', status: 'fail', detail: blocked });
      stopAll('Skipped: LinkedIn must be signed in first.');
      return;
    }
    const nav = await countAfterWait(page, '#global-nav, header.global-nav, [data-test-global-nav]', 10000);
    add({ id: 'session', label: 'Signed in to LinkedIn', usedFor: 'Everything',
      status: nav ? 'ok' : 'warn', detail: nav ? 'Signed in; the feed loaded.' : 'The feed opened but LinkedIn\'s top menu was not found.' });

    // 1b. Feed posts (engagement autopilot). Read-only: nothing is liked.
    await countAfterWait(page, ENGAGE_SEL.card, 10000);
    const feedCards = await readCards(page, 15).catch(() => []);
    const feedItems = feedCards.map((c) => toFeedItem(c, 'HOME_FEED')).filter((i) => i && i.authorName && i.text && i.ageDays !== null);
    const feedCheck = describeCards(feedCards.length, feedItems.length, feedCards.filter((c) => c.hasLike).length);
    add({ id: 'feed-posts', label: 'Feed posts readable', usedFor: 'Autopilot: liking and commenting on relevant posts', ...feedCheck });

    // 2. Own profile
    await wait(1500 + Math.random() * 1000);
    await page.goto('https://www.linkedin.com/in/me/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await wait(2000);
    const ownUrl = page.url().split('?')[0];
    const ownOk = /\/in\/[^/]+\/?$/.test(ownUrl) && !/\/in\/me\/?$/.test(ownUrl);
    const ownName = ownOk ? await page.evaluate(() => (document.querySelector('main h1')?.textContent || '').trim()).catch(() => '') : '';
    add({ id: 'own-profile', label: 'Your profile', usedFor: 'Reading your posts and comments',
      status: ownOk && ownName ? 'ok' : 'fail', detail: ownOk && ownName ? `Opened (${ownName}).` : 'Your profile page could not be read.' });

    // 3. A prospect's profile (optional)
    const target = normalizeProfileUrl(opts.profileUrl);
    if (!target) {
      add({ id: 'prospect-profile', label: 'A prospect\'s profile', usedFor: 'Sending invites and follow-ups, checking who accepted',
        status: 'skipped', detail: opts.profileUrl ? 'That is not a LinkedIn profile link (linkedin.com/in/…).' : 'Add a profile link to check the Connect / Message buttons.' });
    } else {
      await wait(1500 + Math.random() * 1000);
      await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForSelector('main h1', { timeout: 12000 }).catch(() => {});
      await wait(1500);
      const top = await page.evaluate(() => {
        const inTop = (el: Element) => {
          for (let p: Element | null = el; p && p !== document.body; p = p.parentElement) {
            const cls = (p.className || '').toString().toLowerCase();
            if (cls.includes('recommend') || cls.includes('people-also') || cls.includes('suggested')) return false;
            if (cls.includes('pv-top-card') || cls.includes('pv-text-details') || cls.includes('top-card')) return true;
          }
          return false;
        };
        const name = (document.querySelector('main h1')?.textContent || '').replace(/\s+/g, ' ').trim();
        const labels = (Array.from(document.querySelectorAll('main button, main a[role="button"]')) as HTMLElement[])
          .filter(inTop)
          .map((b) => `${(b.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase()}|${(b.getAttribute('aria-label') || '').toLowerCase()}`);
        return { name, labels };
      });
      const parts = top.labels.flatMap((l: string) => l.split('|')).filter(Boolean);
      const card = describeTopCard(parts);
      add({ id: 'prospect-profile', label: 'A prospect\'s profile', usedFor: 'Sending invites and follow-ups, checking who accepted',
        status: top.name ? card.status : 'fail', detail: top.name ? `${top.name}: ${card.detail}` : 'The profile page opened but the person\'s name was not found.' });
    }

    // 4. Messaging
    await wait(1500 + Math.random() * 1000);
    await page.goto('https://www.linkedin.com/messaging/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    const convs = await countAfterWait(page, '.msg-conversation-listitem, .msg-conversation-card');
    const list = convs || await page.evaluate(() => document.querySelectorAll('.msg-conversations-container__conversations-list, [class*="msg-conversations-container"]').length);
    const editor = await page.evaluate(() => document.querySelectorAll('.msg-form__contenteditable, [contenteditable="true"]').length);
    const stamps: string[] = await page.evaluate((sel: string) => Array.from(document.querySelectorAll(sel)).slice(0, 20)
      .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim()), ENGAGE_SEL.threadTime).catch(() => []);
    const parsedStamps = stamps.filter((t) => parseInboxTimestamp(t)).length;
    add({ id: 'messaging', label: 'Messaging', usedFor: 'Reading messages, AI replies, follow-ups',
      status: convs ? 'ok' : list ? 'warn' : 'fail',
      detail: convs ? `${convs} conversations listed${editor ? ', message box found' : ''}${stamps.length ? `; ${parsedStamps} of ${stamps.length} dates understood` : ''}.`
        : list ? 'The messaging page opened but no conversations were listed (fine if you have none).'
        : 'The conversation list was not found. LinkedIn may have changed the messaging page.' });

    // 5. Received invitations
    await wait(1500 + Math.random() * 1000);
    await page.goto('https://www.linkedin.com/mynetwork/invitation-manager/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await wait(2000);
    const cards = await countAfterWait(page, '.invitation-card, [class*="invitation-card"]', 8000);
    const accept = await page.evaluate(() => document.querySelectorAll('button[aria-label^="Accept"], button[aria-label*="accept"], button.invitation-card__action-btn--accept').length);
    const pageText = await page.evaluate(() => (document.querySelector('main')?.textContent || '').toLowerCase());
    const emptyInvites = /no pending invitations|no invitations/.test(pageText);
    add({ id: 'invitations', label: 'Invitations you received', usedFor: 'Co-Pilot accepting invitations',
      status: cards && accept ? 'ok' : cards ? 'warn' : emptyInvites ? 'ok' : 'warn',
      detail: cards ? `${cards} invitations${accept ? ' with Accept buttons' : ', but no Accept button was recognised'}.`
        : emptyInvites ? 'No pending invitations right now (page read fine).'
        : 'No invitation cards were found. Fine if you have none; otherwise LinkedIn may have changed this page.' });

    // 6. Recent posts and comments
    if (ownOk) {
      await wait(1500 + Math.random() * 1000);
      await page.goto(`${ownUrl.replace(/\/+$/, '')}/recent-activity/all/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const posts = await countAfterWait(page, '[data-urn^="urn:li:activity:"]', 12000);
      const comments = posts ? await page.evaluate(() => document.querySelectorAll('article.comments-comment-entity, article.comments-comment-item, article[data-id^="urn:li:comment"]').length) : 0;
      add({ id: 'posts', label: 'Your posts and comments', usedFor: 'Comment replies in the Inbox',
        status: posts ? 'ok' : 'warn',
        detail: posts ? `${posts} recent posts found${comments ? `, ${comments} comments visible` : ''}.` : 'No recent posts found. Fine if you have not posted; otherwise LinkedIn may have changed the activity page.' });
    } else {
      add({ id: 'posts', label: 'Your posts and comments', usedFor: 'Comment replies in the Inbox', status: 'skipped', detail: 'Skipped: your profile could not be opened.' });
    }

    // 7. Content search (engagement autopilot keyword search). Read-only.
    await wait(1500 + Math.random() * 1000);
    await page.goto(contentSearchUrl('sales'), { waitUntil: 'domcontentloaded', timeout: 30000 });
    await countAfterWait(page, ENGAGE_SEL.card, 12000);
    const searchCards = await readCards(page, 10).catch(() => []);
    const searchItems = searchCards.map((c) => toFeedItem(c, 'SEARCH:sales')).filter((i) => i && i.authorName && i.text && i.ageDays !== null);
    add({ id: 'content-search', label: 'Content search readable', usedFor: 'Autopilot: finding posts about your topics',
      ...describeCards(searchCards.length, searchItems.length, searchCards.filter((c) => c.hasLike).length) });

    const after = await guard(page);
    if (after) add({ id: 'session-after', label: 'Still signed in after the check', usedFor: 'Everything', status: 'fail', detail: after });
  });

  return { checkedAt: new Date().toISOString(), overall: overallStatus(items), items };
}

const REMAINING: Array<[string, string, string]> = [
  ['feed-posts', 'Feed posts readable', 'Autopilot: liking and commenting on relevant posts'],
  ['own-profile', 'Your profile', 'Reading your posts and comments'],
  ['prospect-profile', 'A prospect\'s profile', 'Sending invites and follow-ups, checking who accepted'],
  ['messaging', 'Messaging', 'Reading messages, AI replies, follow-ups'],
  ['invitations', 'Invitations you received', 'Co-Pilot accepting invitations'],
  ['posts', 'Your posts and comments', 'Comment replies in the Inbox'],
  ['content-search', 'Content search readable', 'Autopilot: finding posts about your topics'],
];
