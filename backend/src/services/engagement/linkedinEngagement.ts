// Browser readers and actors for the engagement autopilot. Each function does one thing on an open
// page; the decisions live in rules.ts and the sequencing in feedEngagement.ts / reengagement.ts.
// Selectors are in one object so a LinkedIn layout change is fixed in one place.
// UNVERIFIED LIVE: every selector here is from LinkedIn's markup as already used elsewhere in this
// codebase or as documented in the spec; confirm with the health check after deploy.

import { isCheckpointUrl } from '../linkedin/analyzer';
import { isAuthWallUrl } from '../linkedin/outreachSafety';
import { isLoggedOutPage } from '../linkedin/recovery';
import { LIKE_BUTTON_SELECTOR, likeCard, type LikeOutcome } from '../linkedin/likeCard';
import { postAgeDays } from '../linkedin/engagement';
import { normalizeForMatch } from '../linkedin/commentThread';
import { safeClick, safeType } from '../linkedin/humanEngine';
import { parseInboxTimestamp } from './inboxTimestamps';
import type { FeedItem, ThreadMessage, ThreadRow } from './rules';

export const SEL = {
  card: '[data-urn^="urn:li:activity:"], [data-id^="urn:li:activity:"], [data-urn^="urn:li:ugcPost:"], [data-id^="urn:li:ugcPost:"]',
  searchCardFallback: '.reusable-search__result-container',
  cardHeader: '.update-components-header, [class*="header__text"]',
  actorName: '.update-components-actor__title, [class*="actor__title"]',
  actorLink: 'a.update-components-actor__meta-link, a[href*="/in/"], a[href*="/company/"]',
  actorHeadline: '.update-components-actor__description, [class*="actor__description"]',
  actorAge: '.update-components-actor__sub-description, [class*="actor__sub-description"]',
  postText: '.update-components-text, .feed-shared-update-v2__description, [class*="update-components-text"]',
  like: LIKE_BUTTON_SELECTOR,
  ownPhoto: '.global-nav__me-photo, img.global-nav__me-photo, [class*="global-nav__me"] img',
  commentButton: 'button[aria-label*="Comment" i]',
  mainCommentEditor: '.comments-comment-box__form .ql-editor, .comments-comment-box [contenteditable="true"][role="textbox"], [contenteditable="true"][role="textbox"]',
  commentSubmit: 'button.comments-comment-box__submit-button, button[class*="submit-button"]',
  commentItem: 'article.comments-comment-entity, article.comments-comment-item, article[data-id^="urn:li:comment"]',
  commentAuthor: '.comments-comment-meta__description-title, .comments-post-meta__name-text, [class*="comment-meta__description-title"], [class*="post-meta__name"]',
  commentBody: '.comments-comment-item__main-content, .comments-comment-entity__content, [class*="comment-item__main-content"], .update-components-text',
  threadRow: '.msg-conversation-listitem, .msg-conversation-card',
  threadNames: '.msg-conversation-listitem__participant-names, .msg-conversation-card__participant-names, [class*="participant-names"]',
  threadTime: '.msg-conversation-listitem__time-stamp, .msg-conversation-card__time-stamp, time',
  threadLink: 'a[href*="/messaging/thread/"]',
  threadSnippet: '.msg-conversation-card__message-snippet, .msg-conversation-listitem__message-snippet, [class*="message-snippet"]',
  threadList: '.msg-conversations-container__conversations-list, [class*="conversations-list"]',
  message: '.msg-s-event-listitem',
  messageBody: '.msg-s-event-listitem__body',
  threadHeaderProfile: '.msg-thread a[href*="/in/"], .msg-s-message-group__profile-link, .msg-title-bar a[href*="/in/"], [class*="msg-entity-lockup"] a[href*="/in/"]',
  threadHeaderName: '.msg-entity-lockup__entity-title, .msg-title-bar h2, [class*="entity-title"]',
  profileName: 'main h1',
  profileHeadline: 'main .text-body-medium',
  profileCurrentCompany: '[aria-label^="Current company" i]',
} as const;

const pause = (min: number, max: number) => new Promise((r) => setTimeout(r, min + Math.random() * (max - min)));

export type BlockKind = 'CAPTCHA' | 'LOGGED_OUT';

/** LinkedIn stopped us: the whole run must stop and engagement pauses until tomorrow. */
export class EngagementBlockedError extends Error {
  constructor(public kind: BlockKind) {
    super(kind === 'CAPTCHA' ? 'LinkedIn asked for a security check.' : 'LinkedIn is signed out in this browser.');
  }
}

export async function assertNotBlocked(page: any): Promise<void> {
  const url = page.url();
  if (isCheckpointUrl(url)) throw new EngagementBlockedError('CAPTCHA');
  if (isAuthWallUrl(url) || (await isLoggedOutPage(page).catch(() => false))) throw new EngagementBlockedError('LOGGED_OUT');
}

async function go(page: any, url: string) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  await assertNotBlocked(page);
}

/** The signed-in member's name, from the "Me" photo's alt text in the global nav. */
export async function readOwnName(page: any): Promise<string | null> {
  const alt: string = await page.evaluate((sel: string) => (document.querySelector(sel) as HTMLImageElement | null)?.alt || '', SEL.ownPhoto).catch(() => '');
  const name = alt.replace(/^photo of\s+/i, '').replace(/\s+/g, ' ').trim();
  return name || null;
}

// ── Feed ─────────────────────────────────────────────────────────────────────────────────────

export interface RawCard {
  urn: string;
  header: string;
  actorName: string;
  actorUrl: string | null;
  headline: string;
  age: string;
  text: string;
  hasLike: boolean;
  likePressed: boolean;
}

/** Pure: a raw card as read from the page → a FeedItem (null = not a post we can use). */
export function toFeedItem(raw: RawCard, source: string): FeedItem | null {
  const urn = (raw.urn || '').trim();
  if (!/^urn:li:(activity|ugcPost|share):/.test(urn)) return null;
  const age = raw.age || '';
  return {
    urn,
    url: `https://www.linkedin.com/feed/update/${urn}/`,
    authorName: raw.actorName.replace(/\s+/g, ' ').trim().split(/ • | · /)[0].replace(/\b(View .*profile|Premium|Verified)\b.*$/i, '').trim(),
    authorUrl: raw.actorUrl ? raw.actorUrl.split('?')[0] : null,
    authorHeadline: raw.headline.trim() || null,
    ageDays: postAgeDays(age),
    text: raw.text.replace(/…\s*(see more|more)$/i, '').trim(),
    promoted: /\bpromoted\b/i.test(age) || /\bpromoted\b/i.test(raw.header),
    likePressed: raw.likePressed,
    hasLike: raw.hasLike,
    source,
    // `isOtherPersonActivity(header)` cards (someone reacted/reposted) stay eligible: the actor
    // block still names the original author, which is who the decisions are about.
  };
}

export async function readCards(page: any, max: number): Promise<RawCard[]> {
  const raw: RawCard[] = await page.evaluate((sel: typeof SEL, maxItems: number) => {
    const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
    const cards = Array.from(document.querySelectorAll(sel.card)) as HTMLElement[];
    // Nested cards (a reshared post inside a card) would be read twice; keep the outermost.
    const outer = cards.filter((c) => !c.parentElement?.closest(sel.card));
    return outer.slice(0, maxItems).map((el) => {
      const like = el.querySelector(sel.like) as HTMLElement | null;
      const link = el.querySelector(sel.actorLink) as HTMLAnchorElement | null;
      return {
        urn: el.getAttribute('data-urn') || el.getAttribute('data-id') || '',
        header: clean(el.querySelector(sel.cardHeader)?.textContent),
        actorName: clean(el.querySelector(sel.actorName)?.textContent),
        actorUrl: link?.href || null,
        headline: clean(el.querySelector(sel.actorHeadline)?.textContent),
        age: clean(el.querySelector(sel.actorAge)?.textContent),
        text: clean(el.querySelector(sel.postText)?.textContent),
        hasLike: !!like,
        likePressed: like?.getAttribute('aria-pressed') === 'true',
      };
    });
  }, SEL, max);
  return raw;
}

async function scrollAndRead(page: any, max: number, scrolls: number): Promise<RawCard[]> {
  await page.waitForSelector(SEL.card, { timeout: 15_000 }).catch(() => {});
  for (let i = 0; i < scrolls; i++) {
    await page.evaluate(() => window.scrollBy({ top: 700 + Math.random() * 500, behavior: 'smooth' })).catch(() => {});
    await pause(3000, 6000); // dwell like a reader
  }
  return readCards(page, max);
}

export async function collectHomeFeed(page: any, max = 30): Promise<FeedItem[]> {
  await go(page, 'https://www.linkedin.com/feed/');
  const raw = await scrollAndRead(page, max, 4 + Math.floor(Math.random() * 3));
  return raw.map((r) => toFeedItem(r, 'HOME_FEED')).filter((x): x is FeedItem => !!x);
}

export function contentSearchUrl(keyword: string): string {
  return `https://www.linkedin.com/search/results/content/?keywords=${encodeURIComponent(keyword)}&sortBy=%22date_posted%22`;
}

export async function collectSearch(page: any, keyword: string, max = 10): Promise<FeedItem[]> {
  await go(page, contentSearchUrl(keyword));
  const raw = await scrollAndRead(page, max, 2);
  return raw.map((r) => toFeedItem(r, `SEARCH:${keyword}`)).filter((x): x is FeedItem => !!x);
}

async function cardHandle(page: any, urn: string): Promise<any | null> {
  return (await page.$(`[data-urn="${urn}"], [data-id="${urn}"]`)) || null;
}

/** Likes one post: in place if its card is on the current page, else on the post page. */
export async function likePost(page: any, item: Pick<FeedItem, 'urn' | 'url'>): Promise<LikeOutcome> {
  let card = await cardHandle(page, item.urn);
  if (!card) {
    await go(page, item.url);
    await page.waitForSelector(SEL.card, { timeout: 12_000 }).catch(() => {});
    card = (await cardHandle(page, item.urn)) || (await page.$(SEL.card));
  }
  if (!card) return 'NO_BUTTON';
  await pause(3000, 8000); // read the post before reacting
  return likeCard(card);
}

export type CommentOutcome = 'POSTED' | 'ALREADY_COMMENTED' | 'NO_BOX' | 'UNCONFIRMED';

/** Pure: does the comment list contain one by `ownName` (optionally starting with `text`)? */
export function hasCommentBy(comments: Array<{ author: string; text: string }>, ownName: string | null, text?: string): boolean {
  const own = normalizeForMatch(ownName || '');
  const start = text ? normalizeForMatch(text).slice(0, 40) : '';
  return comments.some((c) => {
    const author = normalizeForMatch(c.author);
    const isOwn = author === 'you' || (!!own && (author === own || author.startsWith(`${own} `)));
    if (!isOwn || !start) return isOwn;
    const body = normalizeForMatch(c.text);
    // LinkedIn may truncate long comments ("…see more"): compare whichever side is shorter.
    return body.startsWith(start) || (body.length >= 20 && start.startsWith(body));
  });
}

async function readComments(page: any): Promise<Array<{ author: string; text: string }>> {
  return page.evaluate((sel: typeof SEL) => {
    const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
    return (Array.from(document.querySelectorAll(sel.commentItem)) as HTMLElement[]).map((el) => ({
      author: clean(el.querySelector(sel.commentAuthor)?.textContent),
      text: clean(el.querySelector(sel.commentBody)?.textContent),
    }));
  }, SEL).catch(() => []);
}

/**
 * Posts a top-level comment on someone else's post. Never retries: UNCONFIRMED means the click
 * happened but our comment was not seen afterwards ("check the post").
 */
export async function postTopLevelComment(page: any, postUrl: string, text: string, ownName: string | null): Promise<CommentOutcome> {
  await go(page, postUrl);
  await page.waitForSelector(SEL.card, { timeout: 12_000 }).catch(() => {});
  await pause(4000, 9000);
  if (hasCommentBy(await readComments(page), ownName)) return 'ALREADY_COMMENTED';

  const button = await page.$(SEL.commentButton);
  if (button) { await safeClick(page, button).catch(() => {}); await pause(1200, 2500); }
  // The main box is the first editor that is not inside a comment (reply boxes live in comments).
  const editor = await page.evaluateHandle((sel: typeof SEL) => {
    const all = Array.from(document.querySelectorAll(sel.mainCommentEditor)) as HTMLElement[];
    return all.find((el) => !el.closest(sel.commentItem)) || null;
  }, SEL);
  const box = editor?.asElement?.();
  if (!box) return 'NO_BOX';
  await safeType(page, box, text);
  await pause(800, 1600);
  const submit = await page.evaluateHandle((ed: HTMLElement, sel: typeof SEL) => {
    const form = ed.closest('form, .comments-comment-box, [class*="comment-box"]');
    return (form?.querySelector(sel.commentSubmit) as HTMLElement | null) || null;
  }, box, SEL);
  const submitEl = submit?.asElement?.();
  if (!submitEl) return 'NO_BOX';
  await safeClick(page, submitEl);
  for (let i = 0; i < 8; i++) {
    await pause(1000, 1500);
    if (hasCommentBy(await readComments(page), ownName, text)) return 'POSTED';
  }
  return 'UNCONFIRMED';
}

// ── Messaging ────────────────────────────────────────────────────────────────────────────────

export interface RawThreadRow { names: string; time: string; href: string | null; snippet: string; text: string }

/** Pure: a raw inbox row → ThreadRow (null = unusable). */
export function toThreadRow(raw: RawThreadRow, now: Date): ThreadRow | null {
  if (!raw.href) return null;
  const url = raw.href.startsWith('http') ? raw.href : `https://www.linkedin.com${raw.href}`;
  const threadUrl = url.split('?')[0].replace(/\/?$/, '/');
  const names = raw.names.split(/,| and (?=\S)/).map((n) => n.trim()).filter(Boolean);
  return {
    threadUrl,
    names: names.length ? names : [raw.names.trim()],
    lastActivityAt: parseInboxTimestamp(raw.time, now),
    snippet: raw.snippet,
    sponsored: /\b(sponsored|inmail)\b/i.test(raw.text),
  };
}

export async function readThreadList(page: any, limit: number, now = new Date()): Promise<ThreadRow[]> {
  await go(page, 'https://www.linkedin.com/messaging/');
  await page.waitForSelector(SEL.threadRow, { timeout: 15_000 }).catch(() => {});
  for (let i = 0; i < 12; i++) {
    const count: number = await page.evaluate((s: string) => document.querySelectorAll(s).length, SEL.threadRow).catch(() => 0);
    if (count >= limit) break;
    await page.evaluate((s: string) => {
      const list = document.querySelector(s) as HTMLElement | null;
      if (list) list.scrollTop = list.scrollHeight;
    }, SEL.threadList).catch(() => {});
    await pause(1500, 3000);
  }
  const raw: RawThreadRow[] = await page.evaluate((sel: typeof SEL, max: number) => {
    const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
    return (Array.from(document.querySelectorAll(sel.threadRow)) as HTMLElement[]).slice(0, max).map((el) => ({
      names: clean(el.querySelector(sel.threadNames)?.textContent),
      time: clean(el.querySelector(sel.threadTime)?.textContent),
      href: (el.querySelector(sel.threadLink) as HTMLAnchorElement | null)?.getAttribute('href') || null,
      snippet: clean(el.querySelector(sel.threadSnippet)?.textContent).slice(0, 200),
      text: clean(el.textContent).slice(0, 300),
    }));
  }, SEL, limit);
  return raw.map((r) => toThreadRow(r, now)).filter((x): x is ThreadRow => !!x);
}

/** Messages in an open conversation (`root` = page or the conversation element), oldest first. */
export async function readThreadMessages(root: any, last = 6): Promise<ThreadMessage[]> {
  const all: ThreadMessage[] = await root.evaluate((r: any, sel: typeof SEL) => {
    const scope: ParentNode = r && r.querySelectorAll ? r : document;
    return (Array.from(scope.querySelectorAll(sel.message)) as HTMLElement[]).map((el) => ({
      fromThem: el.classList.contains('msg-s-event-listitem--other') || el.className.includes('--other'),
      text: ((el.querySelector(sel.messageBody)?.textContent) || '').replace(/\s+/g, ' ').trim(),
    })).filter((m) => m.text);
  }, SEL).catch(() => []);
  return all.slice(-last);
}

export interface OpenThread { partnerName: string; profileUrl: string | null; messages: ThreadMessage[] }

export async function openThread(page: any, threadUrl: string): Promise<OpenThread> {
  await go(page, threadUrl);
  await page.waitForSelector(SEL.message, { timeout: 15_000 }).catch(() => {});
  await pause(2000, 4000);
  const header = await page.evaluate((sel: typeof SEL) => {
    const link = document.querySelector(sel.threadHeaderProfile) as HTMLAnchorElement | null;
    const name = (document.querySelector(sel.threadHeaderName)?.textContent || '').replace(/\s+/g, ' ').trim();
    return { name, href: link?.href || null };
  }, SEL).catch(() => ({ name: '', href: null }));
  const messages = await readThreadMessages(page.mainFrame ? page.mainFrame() : page);
  return { partnerName: header.name, profileUrl: header.href ? header.href.split('?')[0] : null, messages };
}

export interface ProfileInfo { name: string; headline: string | null; role: string | null; company: string | null }

/** Pure: "Head of Sales at Acme" → role/company. */
export function splitHeadline(headline: string | null): { role: string | null; company: string | null } {
  const h = (headline || '').trim();
  const m = h.match(/^(.+?)\s+(?:at|@)\s+(.+?)(?:\s*[|•·].*)?$/i);
  if (m) return { role: m[1].trim(), company: m[2].trim() };
  return { role: h ? h.split(/[|•·]/)[0].trim() : null, company: null };
}

export async function readProfile(page: any, profileUrl: string): Promise<ProfileInfo | null> {
  await go(page, profileUrl);
  const found = await page.waitForSelector(SEL.profileName, { timeout: 15_000 }).then(() => true).catch(() => false);
  if (!found) return null;
  await pause(4000, 8000);
  await page.evaluate(() => window.scrollBy({ top: 400 + Math.random() * 300, behavior: 'smooth' })).catch(() => {});
  const info = await page.evaluate((sel: typeof SEL) => {
    const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
    const company = document.querySelector(sel.profileCurrentCompany);
    return {
      name: clean(document.querySelector(sel.profileName)?.textContent),
      headline: clean(document.querySelector(sel.profileHeadline)?.textContent) || null,
      company: clean((company?.getAttribute('aria-label') || '').replace(/^current company:\s*/i, '').replace(/\.\s*click to skip.*$/i, '')) || null,
    };
  }, SEL);
  const split = splitHeadline(info.headline);
  return { name: info.name, headline: info.headline, role: split.role, company: info.company || split.company };
}

