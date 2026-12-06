/**
 * Pure (DOM-free, I/O-free) decision helpers for the LinkedIn automation layer.
 *
 * Everything here is deliberately side-effect free so it can be unit-tested without a browser.
 * The in-page (page.evaluate) code in analyzer.ts / finder.ts cannot import modules, so where a
 * rule must run inside the page its regex SOURCE is exported from here and passed into the
 * evaluate callback as an argument — one definition, two runtimes.
 *
 * Fail-safe rule for every function in this file: when a decision is ambiguous, return the
 * answer that leads to "do not send / mark for review", never "send / record sent".
 */

// ── Relationship degree ──────────────────────────────────────────────────────────────────────

/** Exact top-card degree badge text ("1st", "· 2nd", "3rd+"). Never a substring of other text. */
export const DEGREE_BADGE_SOURCE = '^\\W*(1st|2nd|3rd\\+?)\\W*$';
/** LinkedIn's visually-hidden badge text: "1st degree connection". */
export const DEGREE_HIDDEN_SOURCE = '^\\W*(1st|2nd|3rd\\+?)\\s+degree\\s+connection\\W*$';

export type Degree = '1st' | '2nd' | '3rd';

export function parseDegreeBadge(text: string | null | undefined): Degree | null {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  const m = t.match(new RegExp(DEGREE_BADGE_SOURCE, 'i')) || t.match(new RegExp(DEGREE_HIDDEN_SOURCE, 'i'));
  if (!m) return null;
  const v = m[1].toLowerCase();
  if (v === '1st') return '1st';
  if (v === '2nd') return '2nd';
  return '3rd';
}

// ── Names ────────────────────────────────────────────────────────────────────────────────────

/** Lower-case, strip diacritics/punctuation, collapse whitespace. */
export function normalizePersonName(value: string | null | undefined): string {
  return (value || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Placeholder names the executors use for display only — never a real identity to verify. */
const PLACEHOLDER_NAMES = new Set(['linkedin member', 'linkedin professional', 'unknown prospect', 'unknown']);

export function nameTokens(name: string | null | undefined): string[] {
  const normalized = normalizePersonName(name);
  if (!normalized || PLACEHOLDER_NAMES.has(normalized)) return [];
  return normalized.split(' ').filter(token => token.length >= 2);
}

/**
 * Extracts the person LinkedIn names in an action label, e.g.
 * "Invite Jane Target to connect" → "Jane Target",
 * "Pending, click to withdraw invitation sent to Jane Target" → "Jane Target".
 * Returns null when the label does not name anyone.
 */
export function namedPersonInLabel(label: string | null | undefined): string | null {
  const l = (label || '').replace(/\s+/g, ' ').trim();
  if (!l) return null;
  const patterns = [
    /^invite\s+(.+?)\s+to\s+connect\b/i,
    /invitation\s+sent\s+to\s+(.+?)\s*$/i,
    /^withdraw\s+invitation\s+(?:sent\s+)?to\s+(.+?)\s*$/i,
    /^message\s+(.+?)\s*$/i,
  ];
  for (const re of patterns) {
    const m = l.match(re);
    if (m && m[1]) return m[1].trim();
  }
  return null;
}

/** Number of expected-name tokens that appear as whole tokens of `candidate`. */
export function nameMatchScore(candidate: string | null | undefined, expectedName: string | null | undefined): number {
  const expected = nameTokens(expectedName);
  if (expected.length === 0) return 0;
  const have = new Set(normalizePersonName(candidate).split(' ').filter(Boolean));
  return expected.filter(token => have.has(token)).length;
}

/** True only when every expected token is present (first + last name both match). */
export function isFullNameMatch(candidate: string | null | undefined, expectedName: string | null | undefined): boolean {
  const expected = nameTokens(expectedName);
  return expected.length > 0 && nameMatchScore(candidate, expectedName) === expected.length;
}

// ── Connect candidate selection ──────────────────────────────────────────────────────────────

export interface ConnectCandidateMeta {
  label: string;      // aria-label (may be empty)
  text: string;       // visible text
  visible: boolean;
}

export type ConnectDecision =
  | { index: number; nameVerified: boolean; reason: 'name_match' | 'single_unnamed_candidate' }
  | { index: null; reason: 'none' | 'name_mismatch' | 'ambiguous' };

/**
 * Picks which strict-matched Connect control (already scoped to the profile top card / its
 * open More menu) to click. Rules:
 *  - a candidate whose label names the expected person wins (best token score, visible first);
 *  - if candidates name someone, but nobody matching → refuse (name_mismatch);
 *  - unlabelled candidates are accepted only when exactly one distinct control exists;
 *  - several distinct controls without a verifiable name → refuse (ambiguous).
 * Duplicate copies of the same control (LinkedIn renders 2-3 identical action bars) collapse
 * into one by label/text, preferring the visible copy.
 */
export function decideConnectCandidate(candidates: ConnectCandidateMeta[], expectedName: string | null | undefined): ConnectDecision {
  if (candidates.length === 0) return { index: null, reason: 'none' };
  const expected = nameTokens(expectedName);

  // Collapse duplicates: key → best index (visible preferred).
  const groups = new Map<string, number>();
  candidates.forEach((c, i) => {
    const key = normalizePersonName(c.label) || `text:${normalizePersonName(c.text)}`;
    const existing = groups.get(key);
    if (existing === undefined || (!candidates[existing].visible && c.visible)) groups.set(key, i);
  });
  const distinct = Array.from(groups.values());

  if (expected.length > 0) {
    const scored = distinct
      .map(i => ({ i, named: namedPersonInLabel(candidates[i].label), score: nameMatchScore(namedPersonInLabel(candidates[i].label) || candidates[i].label, expectedName) }))
      .filter(s => s.score > 0)
      .sort((a, b) => (b.score - a.score) || (Number(candidates[b.i].visible) - Number(candidates[a.i].visible)));
    if (scored.length > 0) {
      // Two different named people with the same best score (e.g. "Jane Smith" vs "Jane Doe"
      // for expected "Jane") cannot be told apart — refuse.
      if (scored.length > 1 && scored[1].score === scored[0].score &&
          normalizePersonName(scored[1].named || '') !== normalizePersonName(scored[0].named || '')) {
        return { index: null, reason: 'ambiguous' };
      }
      return { index: scored[0].i, nameVerified: true, reason: 'name_match' };
    }
    const anyNamed = distinct.some(i => !!namedPersonInLabel(candidates[i].label));
    if (anyNamed) return { index: null, reason: 'name_mismatch' };
  } else if (distinct.some(i => !!namedPersonInLabel(candidates[i].label)) && distinct.length > 1) {
    return { index: null, reason: 'ambiguous' };
  }

  if (distinct.length === 1) {
    return { index: distinct[0], nameVerified: false, reason: 'single_unnamed_candidate' };
  }
  return { index: null, reason: 'ambiguous' };
}

// ── Message templates & note length ─────────────────────────────────────────────────────────

/** LinkedIn's free-account note limit (confirmed live via the "238/200" counter). */
export const FREE_NOTE_LIMIT = 200;
/** Premium accounts get 300 characters. Only used when premium is positively known. */
export const PREMIUM_NOTE_LIMIT = 300;

export function noteLimitFor(isPremium?: boolean | null): number {
  return isPremium === true ? PREMIUM_NOTE_LIMIT : FREE_NOTE_LIMIT;
}

const PLACEHOLDER_RE = /\{\{\s*([^{}]*?)\s*\}\}/g;

export interface RenderedTemplate {
  text: string;
  /** Placeholders that could not be resolved (left in `text` verbatim). Non-empty ⇒ do not send. */
  unresolved: string[];
}

/**
 * Replaces {{key}} placeholders. Uses a function replacer (so "$&" etc. in data is literal) and
 * never builds a RegExp from user-controlled field names (so "C++ Skills" cannot throw).
 */
export function renderTemplate(template: string, prospect: any, onCustomFieldParseError?: (err: Error) => void): RenderedTemplate {
  const values: Record<string, string> = {};
  const builtIns = ['firstName', 'lastName', 'company', 'jobTitle', 'location'];
  for (const key of builtIns) values[key] = prospect?.[key] == null ? '' : String(prospect[key]);

  if (prospect?.customFields) {
    try {
      const custom = typeof prospect.customFields === 'string' ? JSON.parse(prospect.customFields) : prospect.customFields;
      if (custom && typeof custom === 'object') {
        for (const [key, value] of Object.entries(custom)) {
          values[key] = value == null ? '' : String(value);
        }
      }
    } catch (err: any) {
      onCustomFieldParseError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }
  const lowerKeys = new Map(Object.keys(values).map(k => [k.trim().toLowerCase(), k]));

  const unresolved: string[] = [];
  const text = (template || '').replace(PLACEHOLDER_RE, (whole: string, rawKey: string) => {
    const key = rawKey.trim();
    if (Object.prototype.hasOwnProperty.call(values, key)) return values[key];
    const ci = lowerKeys.get(key.toLowerCase());
    if (ci !== undefined) return values[ci];
    unresolved.push(key || whole);
    return whole;
  });
  // A stray "{{" or "}}" (malformed placeholder) is also unsafe to send.
  if (/\{\{|\}\}/.test(text) && unresolved.length === 0) unresolved.push('malformed placeholder');
  return { text, unresolved };
}

function graphemes(text: string): string[] {
  const Seg = (Intl as any).Segmenter;
  if (typeof Seg === 'function') {
    return Array.from(new Seg(undefined, { granularity: 'grapheme' }).segment(text), (s: any) => s.segment as string);
  }
  return Array.from(text); // code points — still never splits a surrogate pair
}

export interface FittedNote {
  text: string;
  truncated: boolean;
  originalLength: number;
}

/**
 * Fits text into `limit` UTF-16 units (conservative: ≥ LinkedIn's own character count) without
 * splitting a grapheme (emoji, accents). Prefers cutting at a word boundary; never appends "...".
 */
export function fitNoteToLimit(text: string, limit: number): FittedNote {
  const clean = (text || '').trim();
  if (clean.length <= limit) return { text: clean, truncated: false, originalLength: clean.length };

  let out = '';
  for (const g of graphemes(clean)) {
    if (out.length + g.length > limit) break;
    out += g;
  }
  // Prefer the last word boundary if it keeps at least ~60% of the allowance.
  const lastSpace = out.search(/\s\S*$/);
  if (lastSpace >= Math.floor(limit * 0.6)) out = out.slice(0, lastSpace);
  out = out.replace(/[\s,;:\-–—]+$/u, '');
  return { text: out, truncated: true, originalLength: clean.length };
}

// ── Sign-in state ───────────────────────────────────────────────────────────────────────────

export interface AuthSignals {
  hasGlobalNav: boolean;
  hasPasswordField: boolean;
  hasLoginForm?: boolean;
  hasGuestCopy?: boolean;
  url?: string;
}

export function isAuthWallUrl(url: string | null | undefined): boolean {
  return /\/authwall|\/login|\/uas\/login|\/signup|\/checkpoint\/lg/i.test(url || '');
}

/**
 * Signed-out decision. A password field / login form without LinkedIn's signed-in navigation
 * means signed out REGARDLESS of whether an li_at cookie still exists (revoked sessions keep
 * the cookie). Without a cookie, guest copy or an unreadable DOM is also treated as signed out.
 */
export function isSignedOut(signals: AuthSignals | null, hasLiAtCookie: boolean): boolean {
  if (!signals) return !hasLiAtCookie; // DOM unreadable: only the cookie can vouch for the session
  if (isAuthWallUrl(signals.url)) return true;
  if (!signals.hasGlobalNav && (signals.hasPasswordField || signals.hasLoginForm)) return true;
  if (!hasLiAtCookie && !signals.hasGlobalNav && signals.hasGuestCopy) return true;
  return false;
}

// ── Auto-reply output guard ─────────────────────────────────────────────────────────────────

export const AUTO_REPLY_MAX_LENGTH = 1000;
export const KNOWLEDGE_BASE_VERBATIM_CHARS = 80;

export interface AutoReplyGuardResult {
  ok: boolean;
  reasons: string[];
}

function normalizeForOverlap(s: string): string {
  return (s || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function canonicalUrl(u: string): string {
  return u.trim().replace(/[)\].,!?;:'"]+$/, '').replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '').toLowerCase();
}

/**
 * Screens an AI-drafted reply before it is sent automatically to whoever messaged the account.
 * Anything suspicious → not ok → the caller saves it as a draft for human approval instead.
 */
export function guardAutoReply(
  reply: string,
  opts: { schedulingLink?: string | null; knowledgeBase?: string | null; maxLength?: number }
): AutoReplyGuardResult {
  const reasons: string[] = [];
  const text = reply || '';
  const maxLength = opts.maxLength ?? AUTO_REPLY_MAX_LENGTH;
  if (!text.trim()) reasons.push('empty_reply');
  if (text.length > maxLength) reasons.push('too_long');

  const allowed = opts.schedulingLink ? canonicalUrl(opts.schedulingLink) : null;
  const urlLike = text.match(/\b(?:https?:\/\/|www\.)[^\s<>"]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|co|ai|app|dev|me|ly|link|xyz|info|biz|in|us|uk|gg|to|sh)(?:\/[^\s<>"]*)?/gi) || [];
  for (const raw of urlLike) {
    if (/@/.test(raw)) continue;
    if (allowed && canonicalUrl(raw) === allowed) continue;
    reasons.push('unapproved_url');
    break;
  }

  const kb = normalizeForOverlap(opts.knowledgeBase || '');
  const out = normalizeForOverlap(text);
  const n = KNOWLEDGE_BASE_VERBATIM_CHARS;
  if (kb.length >= n && out.length >= n) {
    for (let i = 0; i + n <= out.length; i += 8) {
      if (kb.includes(out.slice(i, i + n))) { reasons.push('knowledge_base_verbatim'); break; }
    }
  }
  return { ok: reasons.length === 0, reasons };
}

/** Short non-reversible reference for logs instead of a person's name or a thread URL. */
export function logRef(value: string | null | undefined): string {
  const s = value || '';
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `ref_${(h >>> 0).toString(36)}`;
}

// ── Follow-up retry backoff (Prospect model has no attempt columns) ─────────────────────────

export const MAX_FOLLOWUP_ATTEMPTS = 3;
const ATTEMPT_PREFIX_RE = /^\[followup attempt (\d+)\/(\d+)\]\s*/i;
export const FOLLOWUP_GAVE_UP_PREFIX = '[followup gave up]';
export const FOLLOWUP_UNCONFIRMED_PREFIX = '[followup unconfirmed]';

/** Attempt count encoded in followUpError by formatFollowUpError (0 if none). */
export function parseFollowUpAttempts(followUpError: string | null | undefined): number {
  const m = (followUpError || '').match(ATTEMPT_PREFIX_RE);
  return m ? parseInt(m[1], 10) || 0 : 0;
}

export function formatFollowUpError(attempt: number, error: string): string {
  const base = (error || 'Unknown follow-up error').replace(ATTEMPT_PREFIX_RE, '');
  if (attempt >= MAX_FOLLOWUP_ATTEMPTS) return `${FOLLOWUP_GAVE_UP_PREFIX} after ${attempt} attempts: ${base}`;
  return `[followup attempt ${attempt}/${MAX_FOLLOWUP_ATTEMPTS}] ${base}`;
}

/** Exponential backoff between failed follow-up attempts: 1h, 4h, 16h… */
export function followUpBackoffMs(attempt: number): number {
  return 60 * 60 * 1000 * Math.pow(4, Math.max(0, attempt - 1));
}
