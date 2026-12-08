// Pure decision rules for the engagement autopilot. No database, browser or AI here, so every
// "should we act on this?" decision is unit-testable.

import { normalizeForMatch } from '../linkedin/commentThread';
import { daysSince } from './inboxTimestamps';

// ── Feed ─────────────────────────────────────────────────────────────────────────────────────

export interface FeedItem {
  urn: string;
  url: string;
  authorName: string;
  authorUrl: string | null;
  authorHeadline: string | null;
  ageDays: number | null;
  text: string;
  promoted: boolean;
  likePressed: boolean;
  hasLike: boolean;
  source: string; // HOME_FEED | SEARCH:<keyword>
}

export type SkipReason = 'LOW_RELEVANCE' | 'COMPETITOR' | 'AVOID_TOPIC' | 'TOO_OLD' | 'OWN_POST' | 'PROMOTED' | 'DUPLICATE' | 'BUDGET' | 'NO_TEXT' | 'IN_CONVERSATION';

export interface Prefiltered {
  candidates: FeedItem[];
  skipped: Array<{ item: FeedItem; reason: SkipReason }>;
}

function nameKey(s: string | null | undefined): string {
  return normalizeForMatch(s || '');
}

/** Drops posts that must never be scored: seen before, own, promoted, too old, empty. */
export function prefilterFeed(items: FeedItem[], opts: { knownUrns: Set<string>; ownName: string | null; maxPostAgeDays: number }): Prefiltered {
  const out: Prefiltered = { candidates: [], skipped: [] };
  const seen = new Set<string>();
  const own = nameKey(opts.ownName);
  for (const item of items) {
    if (!item.urn || seen.has(item.urn) || opts.knownUrns.has(item.urn)) continue; // silently: already handled
    seen.add(item.urn);
    if (item.promoted) { out.skipped.push({ item, reason: 'PROMOTED' }); continue; }
    if (own && nameKey(item.authorName) === own) { out.skipped.push({ item, reason: 'OWN_POST' }); continue; }
    if (item.ageDays === null || item.ageDays > opts.maxPostAgeDays) { out.skipped.push({ item, reason: 'TOO_OLD' }); continue; }
    if (item.text.trim().length < 20) { out.skipped.push({ item, reason: 'NO_TEXT' }); continue; }
    out.candidates.push(item);
  }
  return out;
}

/** True when the author, their headline or the post names one of the user's competitors. */
export function mentionsCompetitor(item: Pick<FeedItem, 'authorName' | 'authorHeadline' | 'text'>, competitors: string[]): boolean {
  const hay = ` ${nameKey(`${item.authorName} ${item.authorHeadline || ''} ${item.text}`)} `;
  return competitors.some((c) => {
    const k = nameKey(c);
    return k.length >= 2 && hay.includes(` ${k} `);
  });
}

/** True when the post text contains one of the user's "avoid" topics (comma/newline list). */
export function hitsAvoidTopic(text: string, avoidTopics: string | null | undefined): boolean {
  const topics = String(avoidTopics || '').split(/[\n,;]/).map((t) => nameKey(t)).filter((t) => t.length >= 3);
  const hay = ` ${nameKey(text)} `;
  return topics.some((t) => hay.includes(` ${t} `));
}

export interface Relevance {
  score: number;
  reason: string;
  topicMatch: string | null;
  isCompetitor: boolean;
  avoidTopicHit: boolean;
  worthComment: boolean;
}

export type FeedDecision =
  | { action: 'SKIP'; reason: SkipReason }
  | { action: 'ENGAGE'; like: boolean; comment: boolean };

export function commentThreshold(minRelevance: number): number {
  return Math.max(minRelevance + 10, 80);
}

/**
 * What to do with one scored post. Competitor and avoid-topic posts are never touched; a like
 * needs the like threshold and budget; a comment needs the higher comment threshold, the AI's
 * "worth commenting" and budget.
 */
export function decideFeedAction(
  item: FeedItem,
  rel: Relevance,
  ctx: { minRelevance: number; likesEnabled: boolean; commentMode: string; likesLeft: number; commentsLeft: number; competitors: string[]; avoidTopics?: string | null },
): FeedDecision {
  if (rel.isCompetitor || mentionsCompetitor(item, ctx.competitors)) return { action: 'SKIP', reason: 'COMPETITOR' };
  if (rel.avoidTopicHit || hitsAvoidTopic(item.text, ctx.avoidTopics)) return { action: 'SKIP', reason: 'AVOID_TOPIC' };
  if (rel.score < ctx.minRelevance) return { action: 'SKIP', reason: 'LOW_RELEVANCE' };
  const like = ctx.likesEnabled && ctx.likesLeft > 0 && !item.likePressed && item.hasLike;
  const comment = ctx.commentMode !== 'OFF' && ctx.commentsLeft > 0 && rel.worthComment && rel.score >= commentThreshold(ctx.minRelevance);
  if (!like && !comment) return item.likePressed ? { action: 'ENGAGE', like: false, comment: false } : { action: 'SKIP', reason: 'BUDGET' };
  return { action: 'ENGAGE', like, comment };
}

/** Next keywords to search this run (rotates through the list across runs). */
export function rotateKeywords(keywords: string[], cursor: number, perRun = 3): { picked: string[]; nextCursor: number } {
  if (!keywords.length) return { picked: [], nextCursor: 0 };
  const start = ((cursor % keywords.length) + keywords.length) % keywords.length;
  const picked: string[] = [];
  for (let i = 0; i < Math.min(perRun, keywords.length); i++) picked.push(keywords[(start + i) % keywords.length]);
  return { picked, nextCursor: (start + picked.length) % keywords.length };
}

// ── Re-engagement ────────────────────────────────────────────────────────────────────────────

export interface ThreadRow {
  threadUrl: string;
  names: string[];
  lastActivityAt: Date | null;
  snippet: string;
  sponsored: boolean;
}

export interface ThreadMessage { fromThem: boolean; text: string }

export function isGroupThread(row: Pick<ThreadRow, 'names'>): boolean {
  if (row.names.length > 1) return true;
  return /,| and \d+ other| & /i.test(row.names[0] || '');
}

export interface ContactLedger { verdict: string; nextEligibleAt: Date | null }

export type ThreadSkip = 'GROUP' | 'SPONSORED' | 'NOT_QUIET' | 'UNKNOWN_DATE' | 'COOLDOWN' | 'DECLINED' | 'DRAFT_OPEN';

/** Whether a conversation may be looked at this run, and why not. */
export function threadEligibility(
  row: ThreadRow,
  ctx: { silentDays: number; now: Date; ledger?: ContactLedger | null; openDraft: boolean },
): { ok: true } | { ok: false; reason: ThreadSkip } {
  if (row.sponsored) return { ok: false, reason: 'SPONSORED' };
  if (isGroupThread(row)) return { ok: false, reason: 'GROUP' };
  if (!row.lastActivityAt) return { ok: false, reason: 'UNKNOWN_DATE' };
  if (daysSince(row.lastActivityAt, ctx.now) < ctx.silentDays) return { ok: false, reason: 'NOT_QUIET' };
  if (ctx.openDraft) return { ok: false, reason: 'DRAFT_OPEN' };
  if (ctx.ledger?.verdict === 'DECLINED') return { ok: false, reason: 'DECLINED' };
  if (ctx.ledger?.nextEligibleAt && ctx.ledger.nextEligibleAt.getTime() > ctx.now.getTime()) return { ok: false, reason: 'COOLDOWN' };
  return { ok: true };
}

const DECLINE_PATTERNS = [
  /\bnot interested\b/, /\bno thanks?\b/, /\bno,? thank you\b/, /\bunsubscribe\b/, /\bstop (messaging|contacting|sending)\b/,
  /\bplease (don'?t|do not) (message|contact)\b/, /\bremove me\b/, /\balready (have|work with|using) (a|an|another)\b/, /\bnot a fit\b/,
];

/** A quick, conservative "they said no" check that runs before (and in addition to) the AI. */
export function theyDeclined(messages: ThreadMessage[]): boolean {
  return messages.some((m) => m.fromThem && DECLINE_PATTERNS.some((p) => p.test(m.text.toLowerCase())));
}

/** Text that identifies the newest message, for "did anything happen since the draft?". */
export function lastMessageKey(messages: ThreadMessage[]): string {
  const last = messages[messages.length - 1];
  return last ? `${last.fromThem ? 'them' : 'me'}:${normalizeForMatch(last.text).slice(0, 120)}` : '';
}

/** Something new was written in the thread since `storedKey` was taken. */
export function threadChangedSince(storedKey: string | null | undefined, current: ThreadMessage[]): boolean {
  if (!storedKey) return false;
  return lastMessageKey(current) !== storedKey;
}

/** How conversation text is stored on the draft (shown in the Inbox and fed to the AI). */
export function formatConversation(messages: ThreadMessage[], partnerName: string): string {
  return messages.map((m) => `${m.fromThem ? partnerName : 'Me'}: ${m.text.replace(/\s+/g, ' ').trim()}`).join('\n');
}

/** Key of the newest message in text written by formatConversation (one message per line). */
export function lastKeyFromConversationText(conversationText: string | null | undefined, partnerName: string): string {
  const lines = String(conversationText || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const last = lines[lines.length - 1];
  if (!last) return '';
  if (last.startsWith('Me: ')) return lastMessageKey([{ fromThem: false, text: last.slice(4) }]);
  const prefix = `${partnerName}: `;
  return lastMessageKey([{ fromThem: true, text: last.startsWith(prefix) ? last.slice(prefix.length) : last.replace(/^[^:]{1,80}:\s/, '') }]);
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}
