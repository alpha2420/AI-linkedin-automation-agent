// Pure helpers for LinkedIn engagement: reading counts and post ages as LinkedIn prints them,
// and matching posts on LinkedIn back to the posts this app published. No browser code here.

import { normalizeForMatch } from './commentThread';

/** At most this many warm-up likes per LinkedIn account per day (all campaigns together). */
export const WARMUP_LIKE_DAILY_CAP = 25;
/** Only posts newer than this are liked; liking a two-year-old post looks odd. */
export const WARMUP_MAX_POST_AGE_DAYS = 30;
/** Allowed wait between the warm-up visit and the invite. */
export const WARMUP_WAIT_HOURS = { min: 4, max: 168, fallback: 24 };

export function clampWarmUpWaitHours(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n <= 0) return WARMUP_WAIT_HOURS.fallback;
  return Math.min(Math.max(n, WARMUP_WAIT_HOURS.min), WARMUP_WAIT_HOURS.max);
}

/** "1,234" → 1234, "1.2K" → 1200, "3M" → 3000000. null when there is no number. */
export function parseCount(text: string | null | undefined): number | null {
  const m = String(text || '').replace(/ /g, ' ').match(/(\d[\d,]*(?:\.\d+)?)\s*([KkMm])?(?![a-z])/);
  if (!m) return null;
  const base = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(base)) return null;
  const mult = m[2] ? (m[2].toLowerCase() === 'k' ? 1_000 : 1_000_000) : 1;
  return Math.round(base * mult);
}

const NUM = '(\\d[\\d,]*(?:\\.\\d+)?\\s*[KkMm]?)';

function countBefore(text: string, word: string): number | null {
  const m = text.match(new RegExp(`${NUM}\\s+${word}`, 'i'));
  return m ? parseCount(m[1]) : null;
}

export interface PostCounts { reactions: number | null; comments: number | null; reposts: number | null; impressions: number | null }

/**
 * Counts from the text and aria-labels under a post ("42 reactions", "Asha Rao and 41 others",
 * "7 comments", "2 reposts", "1,203 impressions"). `reactionsText` is the bare reactions counter
 * when LinkedIn shows one ("42"). Unknown values stay null so they never overwrite real numbers.
 */
export function readPostCounts(socialText: string, reactionsText?: string | null): PostCounts {
  const text = (socialText || '').replace(/\s+/g, ' ');
  let reactions = countBefore(text, 'reactions?');
  if (reactions === null) {
    const others = text.match(/and\s+(\d[\d,]*)\s+others?/i);
    if (others) reactions = (parseCount(others[1]) || 0) + 1;
  }
  if (reactions === null && reactionsText && /^\s*\d[\d,.]*\s*[KkMm]?\s*$/.test(reactionsText)) reactions = parseCount(reactionsText);
  return {
    reactions,
    comments: countBefore(text, 'comments?'),
    reposts: countBefore(text, 'reposts?'),
    impressions: countBefore(text, 'impressions?'),
  };
}

const UNIT_DAYS: Record<string, number> = {
  s: 0, sec: 0, second: 0, m: 0, min: 0, minute: 0, h: 0, hr: 0, hour: 0,
  d: 1, day: 1, w: 7, wk: 7, week: 7, mo: 30, month: 30, y: 365, yr: 365, year: 365,
};

/** Age of a post in days from LinkedIn's "3w • Edited", "5mo", "13h" or "2 weeks ago". null if unknown. */
export function postAgeDays(text: string | null | undefined): number | null {
  const t = String(text || '').toLowerCase();
  const long = t.match(/(\d+)\s*(second|minute|hour|day|week|month|year)s?\s+ago/);
  if (long) return Number(long[1]) * UNIT_DAYS[long[2]];
  const short = t.match(/(?:^|[^a-z\d])(\d+)\s*(mo|yr|wk|min|sec|hr|s|m|h|d|w|y)(?![a-z])/);
  if (short) return Number(short[1]) * UNIT_DAYS[short[2]];
  return null;
}

/** Feed items that are someone else's post the person only reacted to, reposted or commented on. */
export function isOtherPersonActivity(headerText: string | null | undefined): boolean {
  return /\b(reposted|commented|likes? this|loves? this|celebrates? this|supports? this|finds? this|reacted|replied)\b/i.test(String(headerText || ''));
}

export interface PublishedPostRef { id: string; content: string; linkedinUrn: string | null }

/**
 * The published post a LinkedIn feed item belongs to: by its stored urn first, otherwise by the
 * opening words of the text (LinkedIn cuts long posts off with "…see more").
 */
export function matchPublishedPost(urn: string, feedText: string, posts: PublishedPostRef[], taken: Set<string> = new Set()): string | null {
  const byUrn = posts.find((p) => p.linkedinUrn && p.linkedinUrn === urn);
  if (byUrn) return byUrn.id;
  const feed = normalizeForMatch(feedText.replace(/…\s*(see more|more)\s*$/i, ''));
  if (feed.length < 15) return null;
  for (const p of posts) {
    if (p.linkedinUrn || taken.has(p.id)) continue;
    const mine = normalizeForMatch(p.content);
    if (mine.length < 15) continue;
    const probe = mine.slice(0, 80);
    if (feed.includes(probe) || mine.includes(feed.slice(0, 80))) return p.id;
  }
  return null;
}
