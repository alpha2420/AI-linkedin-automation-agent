// Pure logic for Settings → Autopilot (engagement): types mirroring the /api/engagement contract,
// limits and validation, chip lists, status header, activity labels. No React, no fetching.

export type CommentMode = 'OFF' | 'DRAFT' | 'AUTO';
export type ReengageMode = 'DRAFT' | 'AUTO';

export interface EngagementSettings {
  feedEnabled: boolean;
  feedLikesEnabled: boolean;
  feedCommentMode: CommentMode;
  feedKeywords: string[];
  feedUseHomeFeed: boolean;
  competitors: string[];
  minRelevance: number;
  maxPostAgeDays: number;
  dailyLikeLimit: number;
  dailyCommentLimit: number;
  reengageEnabled: boolean;
  reengageMode: ReengageMode;
  reengageSilentDays: number;
  reengageCooldownDays: number;
  dailyReengageLimit: number;
  reengageScanLimit: number;
  lastFeedRunAt: string | null;
  lastReengageRunAt: string | null;
  pausedUntil: string | null;
  pauseReason: string | null;
}

export interface EngagementLimits { likeMax: number; commentMax: number; commentAutoMax: number; reengageMax: number; reengageAutoMax: number }

export interface SettingsResponse {
  settings: EngagementSettings;
  profileReady: boolean;
  missingProfile: string[];
  aiConfigured: boolean;
  limits: EngagementLimits;
}

export interface EngagementStats {
  today: {
    likes: { used: number; limit: number; warmUp: number };
    comments: { posted: number; drafted: number; limit: number };
    reengage: { sent: number; drafted: number; limit: number };
  };
  last7Days: Array<{ date: string; likes: number; comments: number; reengage: number }>;
  pausedUntil: string | null;
  pauseReason: string | null;
  lastFeedRunAt: string | null;
  lastReengageRunAt: string | null;
  browserRunning: boolean;
}

export type FeedAction = 'LIKED' | 'ALREADY_LIKED' | 'SKIPPED' | 'COMMENT_DRAFTED' | 'COMMENT_POSTED' | 'FAILED' | 'PENDING';
export type SkipReason = 'LOW_RELEVANCE' | 'COMPETITOR' | 'AVOID_TOPIC' | 'TOO_OLD' | 'OWN_POST' | 'PROMOTED' | 'DUPLICATE' | 'BUDGET' | 'NO_TEXT' | 'IN_CONVERSATION';
export type Verdict = 'FIT' | 'NOT_FIT' | 'DECLINED' | 'UNREACHABLE' | 'PENDING_DRAFT' | 'CONTACTED';

export interface FeedActivity {
  id: string; at: string; action: FeedAction | string; skipReason: SkipReason | string | null;
  postUrl: string; authorName: string; authorHeadline: string | null; excerpt: string;
  relevance: number | null; reason: string | null; source: string; commentDraftId: string | null;
}

export interface ReengageActivity {
  id: string; at: string; personName: string; profileUrl: string | null; threadUrl: string;
  verdict: Verdict | string; reason: string | null; currentRole: string | null; currentCompany: string | null;
  lastActivityAt: string | null; draftId: string | null; contactedAt: string | null; nextEligibleAt: string | null;
}

export type ActivityType = 'feed' | 'reengage';
export interface ActivityPage<T> { items: T[]; nextCursor: string | null }

/** Server hard caps, used when an older server does not send `limits`. */
export const DEFAULT_LIMITS: EngagementLimits = { likeMax: 40, commentMax: 15, commentAutoMax: 5, reengageMax: 15, reengageAutoMax: 10 };

export const RANGES = {
  minRelevance: { min: 50, max: 95 },
  maxPostAgeDays: { min: 1, max: 30 },
  reengageSilentDays: { min: 14, max: 365 },
  reengageCooldownDays: { min: 30, max: 365 },
  reengageScanLimit: { min: 10, max: 100 },
} as const;

export const MAX_CHIPS = 20;
export const MAX_CHIP_LENGTH = 60;

const clampInt = (v: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number.isFinite(v) ? v : min)));

/** Daily caps the UI allows right now: Automatic modes have their own, lower ceiling. */
export function capsFor(s: Pick<EngagementSettings, 'feedCommentMode' | 'reengageMode'>, limits: EngagementLimits = DEFAULT_LIMITS) {
  return {
    likes: limits.likeMax,
    comments: s.feedCommentMode === 'AUTO' ? limits.commentAutoMax : limits.commentMax,
    reengage: s.reengageMode === 'AUTO' ? limits.reengageAutoMax : limits.reengageMax,
  };
}

/** The same clamping the server does, so the form never shows a number that will be changed on save. */
export function clampSettings(s: EngagementSettings, limits: EngagementLimits = DEFAULT_LIMITS): EngagementSettings {
  const caps = capsFor(s, limits);
  return {
    ...s,
    minRelevance: clampInt(s.minRelevance, RANGES.minRelevance.min, RANGES.minRelevance.max),
    maxPostAgeDays: clampInt(s.maxPostAgeDays, RANGES.maxPostAgeDays.min, RANGES.maxPostAgeDays.max),
    dailyLikeLimit: clampInt(s.dailyLikeLimit, 0, caps.likes),
    dailyCommentLimit: clampInt(s.dailyCommentLimit, 0, caps.comments),
    dailyReengageLimit: clampInt(s.dailyReengageLimit, 0, caps.reengage),
    reengageSilentDays: clampInt(s.reengageSilentDays, RANGES.reengageSilentDays.min, RANGES.reengageSilentDays.max),
    reengageCooldownDays: clampInt(s.reengageCooldownDays, RANGES.reengageCooldownDays.min, RANGES.reengageCooldownDays.max),
    reengageScanLimit: clampInt(s.reengageScanLimit, RANGES.reengageScanLimit.min, RANGES.reengageScanLimit.max),
  };
}

export type SettingsErrors = Partial<Record<keyof EngagementSettings, string>>;

/** Plain-language problems that block saving (the server re-checks and answers 400 {error, field}). */
export function validateSettings(s: EngagementSettings, limits: EngagementLimits = DEFAULT_LIMITS): SettingsErrors {
  const e: SettingsErrors = {};
  const caps = capsFor(s, limits);
  const between = (k: keyof EngagementSettings, min: number, max: number, what: string) => {
    const v = s[k] as number;
    if (!Number.isFinite(v) || v < min || v > max) e[k] = `${what} must be between ${min} and ${max}.`;
  };
  between('dailyLikeLimit', 0, caps.likes, 'Likes a day');
  between('dailyCommentLimit', 0, caps.comments, s.feedCommentMode === 'AUTO' ? 'Automatic comments a day' : 'Comments a day');
  between('dailyReengageLimit', 0, caps.reengage, s.reengageMode === 'AUTO' ? 'Automatic messages a day' : 'Messages a day');
  between('minRelevance', RANGES.minRelevance.min, RANGES.minRelevance.max, 'Relevance');
  between('maxPostAgeDays', RANGES.maxPostAgeDays.min, RANGES.maxPostAgeDays.max, 'Post age');
  between('reengageSilentDays', RANGES.reengageSilentDays.min, RANGES.reengageSilentDays.max, 'Quiet days');
  between('reengageCooldownDays', RANGES.reengageCooldownDays.min, RANGES.reengageCooldownDays.max, 'Days before contacting again');
  if (s.feedEnabled && !s.feedUseHomeFeed && s.feedKeywords.length === 0) {
    e.feedKeywords = 'Add at least one topic, or turn on "Also read my home feed".';
  }
  if (s.feedEnabled && !s.feedLikesEnabled && s.feedCommentMode === 'OFF') {
    e.feedCommentMode = 'Likes and comments are both off, so nothing would happen. Turn one on.';
  }
  return e;
}

/** Only the fields that changed, for PUT (server accepts a partial DTO). Read-only run fields are never sent. */
const READ_ONLY: Array<keyof EngagementSettings> = ['lastFeedRunAt', 'lastReengageRunAt', 'pausedUntil', 'pauseReason'];
export function settingsPatch(before: EngagementSettings, after: EngagementSettings): Partial<EngagementSettings> {
  const out: Partial<EngagementSettings> = {};
  (Object.keys(after) as Array<keyof EngagementSettings>).forEach((k) => {
    if (READ_ONLY.includes(k)) return;
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) (out as any)[k] = after[k];
  });
  return out;
}

/** "cold email, deliverability\nB2B leads" → ['cold email', 'deliverability', 'B2B leads'], deduped, trimmed, capped. */
export function parseChips(text: string): string[] {
  return addChips([], text);
}

export function addChips(existing: string[], text: string): string[] {
  const out = [...existing];
  const seen = new Set(existing.map((c) => c.toLowerCase()));
  for (const raw of (text || '').split(/[\n,;]+/)) {
    const chip = raw.replace(/\s+/g, ' ').trim().replace(/^#/, '').slice(0, MAX_CHIP_LENGTH);
    if (!chip || seen.has(chip.toLowerCase()) || out.length >= MAX_CHIPS) continue;
    seen.add(chip.toLowerCase());
    out.push(chip);
  }
  return out;
}

/**
 * Topic ideas from About you (products, services, industry, audience), minus what is already chosen.
 * Short phrases only: they are used as LinkedIn search terms.
 */
export function suggestKeywords(memory: Record<string, any> | null | undefined, chosen: string[] = [], max = 6): string[] {
  if (!memory) return [];
  const fields = ['products', 'services', 'industry', 'targetAudience'];
  const taken = new Set(chosen.map((c) => c.toLowerCase()));
  const out: string[] = [];
  for (const f of fields) {
    for (const raw of String(memory[f] || '').split(/[\n,;]+|\band\b/)) {
      const phrase = raw.replace(/[()"'.]/g, ' ').replace(/\s+/g, ' ').trim();
      const words = phrase.split(' ').filter(Boolean);
      if (words.length === 0 || words.length > 4 || phrase.length < 3) continue;
      if (taken.has(phrase.toLowerCase())) continue;
      taken.add(phrase.toLowerCase());
      out.push(phrase);
      if (out.length >= max) return out;
    }
  }
  return out;
}

export const PROFILE_FIELD_LABEL: Record<string, string> = {
  companyDesc: 'what your company does',
  products: 'your products',
  services: 'your services',
  targetAudience: 'who your customers are',
  companyName: 'your company name',
  industry: 'your industry',
};

export function missingProfileText(missing: string[]): string {
  const names = missing.map((m) => PROFILE_FIELD_LABEL[m] || m);
  if (names.length === 0) return 'Tell the AI about your business first.';
  if (names.length === 1) return `Add ${names[0]} in About you, so the AI knows which posts and people matter to you.`;
  return `Add ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} in About you, so the AI knows which posts and people matter to you.`;
}

// ── Status header ─────────────────────────────────────────────────────────────────────────

export type HeaderState = 'loading' | 'profile' | 'ai' | 'paused' | 'browser' | 'off' | 'on';
export interface HeaderInfo { state: HeaderState; tone: 'neutral' | 'warning' | 'danger' | 'success'; title: string; detail: string }

/** One line that says what the autopilot is doing right now, most blocking reason first. */
export function headerInfo(opts: {
  settings: SettingsResponse | null; stats: EngagementStats | null; browserRunning: boolean; now?: number;
}): HeaderInfo {
  const { settings, stats, browserRunning } = opts;
  const now = opts.now ?? Date.now();
  if (!settings) return { state: 'loading', tone: 'neutral', title: 'Loading…', detail: '' };
  const s = settings.settings;
  const anyOn = s.feedEnabled || s.reengageEnabled;
  if (!settings.profileReady) return { state: 'profile', tone: 'warning', title: 'Fill in About you first', detail: missingProfileText(settings.missingProfile) };
  if (!settings.aiConfigured) return { state: 'ai', tone: 'warning', title: 'AI is not set up on this server', detail: 'The autopilot needs AI to decide what is relevant and to write drafts. Ask your admin to add the AI key.' };
  const pausedUntil = stats?.pausedUntil ?? s.pausedUntil;
  if (pausedUntil && new Date(pausedUntil).getTime() > now) {
    return { state: 'paused', tone: 'danger', title: `Paused until ${formatWhen(pausedUntil, now)}`, detail: pauseReasonText(stats?.pauseReason ?? s.pauseReason) };
  }
  if (!anyOn) return { state: 'off', tone: 'neutral', title: 'Autopilot is off', detail: 'Turn on one of the features below. Nothing happens on LinkedIn until you do.' };
  if (!browserRunning) return { state: 'browser', tone: 'warning', title: 'Waiting for the LinkedIn browser', detail: 'The autopilot only works while the LinkedIn browser is running and signed in.' };
  const parts = [s.feedEnabled && 'engaging with relevant posts', s.reengageEnabled && 'bringing back quiet conversations'].filter(Boolean);
  return { state: 'on', tone: 'success', title: 'Autopilot is on', detail: `It is ${parts.join(' and ')} during your active hours.` };
}

export function pauseReasonText(reason: string | null | undefined): string {
  const r = (reason || '').toLowerCase();
  if (r.includes('captcha') || r.includes('checkpoint') || r.includes('security')) return 'LinkedIn asked for a security check. Open the browser, solve it, then click Resume.';
  if (r.includes('logged') || r.includes('signed out') || r.includes('auth')) return 'LinkedIn signed this account out. Sign in again, then click Resume.';
  return reason ? `${reason} Click Resume when it is fixed.` : 'It stopped to keep your account safe. Click Resume when ready.';
}

// ── Meters ────────────────────────────────────────────────────────────────────────────────

export function meter(used: number, limit: number): { pct: number; tone: 'ok' | 'near' | 'full'; label: string } {
  const safeLimit = Math.max(0, limit || 0);
  const pct = safeLimit === 0 ? 0 : Math.min(100, Math.round((Math.max(0, used) / safeLimit) * 100));
  return { pct, tone: safeLimit > 0 && used >= safeLimit ? 'full' : pct >= 80 ? 'near' : 'ok', label: `${used} / ${safeLimit}` };
}

// ── Activity labels ───────────────────────────────────────────────────────────────────────

export type ActivityTone = 'success' | 'info' | 'warning' | 'danger' | 'muted';

export const FEED_ACTION: Record<string, { label: string; tone: ActivityTone }> = {
  LIKED: { label: 'Liked', tone: 'success' },
  ALREADY_LIKED: { label: 'Already liked', tone: 'muted' },
  COMMENT_DRAFTED: { label: 'Comment drafted', tone: 'info' },
  COMMENT_POSTED: { label: 'Commented', tone: 'success' },
  SKIPPED: { label: 'Skipped', tone: 'muted' },
  FAILED: { label: 'Failed', tone: 'danger' },
  PENDING: { label: 'Working…', tone: 'info' },
};

export const SKIP_REASON: Record<string, string> = {
  LOW_RELEVANCE: 'Not related enough to your business',
  COMPETITOR: 'Posted by a competitor',
  AVOID_TOPIC: 'Touches a topic you avoid',
  TOO_OLD: 'Post is too old',
  OWN_POST: 'Your own post',
  PROMOTED: 'Sponsored post',
  DUPLICATE: 'Already handled',
  BUDGET: 'Daily limit reached',
  NO_TEXT: 'No text to judge',
  IN_CONVERSATION: 'Re-engagement message pending with this person',
};

export const VERDICT: Record<string, { label: string; tone: ActivityTone }> = {
  FIT: { label: 'Good fit', tone: 'success' },
  PENDING_DRAFT: { label: 'Draft waiting for you', tone: 'info' },
  CONTACTED: { label: 'Message sent', tone: 'success' },
  NOT_FIT: { label: 'Not a fit', tone: 'muted' },
  DECLINED: { label: 'Said no before', tone: 'warning' },
  UNREACHABLE: { label: 'Could not open', tone: 'danger' },
};

export const isSkippedFeed = (a: Pick<FeedActivity, 'action'>) => a.action === 'SKIPPED' || a.action === 'ALREADY_LIKED';
export const isSkippedReengage = (a: Pick<ReengageActivity, 'verdict'>) => a.verdict === 'NOT_FIT' || a.verdict === 'DECLINED' || a.verdict === 'UNREACHABLE';

/** Where a post came from: "Home feed" or "Search: cold email". */
export function sourceLabel(source: string): string {
  if (!source || source === 'HOME_FEED') return 'Home feed';
  const m = /^SEARCH:(.*)$/i.exec(source);
  return m ? `Search: ${m[1].trim()}` : source;
}

export function feedReason(a: FeedActivity): string {
  if (a.action === 'SKIPPED' && a.skipReason) return SKIP_REASON[a.skipReason] || a.reason || 'Skipped';
  return a.reason || '';
}

export function relevanceTone(score: number | null | undefined): ActivityTone {
  if (score == null) return 'muted';
  return score >= 80 ? 'success' : score >= 60 ? 'info' : 'muted';
}

// ── Times ─────────────────────────────────────────────────────────────────────────────────

export function formatWhen(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const sameDay = new Date(now).toDateString() === d.toDateString();
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return `today ${time}`;
  const tomorrow = new Date(now + 86_400_000).toDateString() === d.toDateString();
  if (tomorrow) return `tomorrow ${time}`;
  return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${time}`;
}

/** "never", "5 min ago", "3 h ago", "2 days ago". */
export function lastRunText(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'Never run yet';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return 'Never run yet';
  const min = Math.max(0, Math.round((now - t) / 60_000));
  if (min < 1) return 'Last run just now';
  if (min < 60) return `Last run ${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `Last run ${h} h ago`;
  const d = Math.round(h / 24);
  return `Last run ${d} day${d === 1 ? '' : 's'} ago`;
}

/** Why "Run now" is unavailable, or null. Mirrors the server's 409/400 answers so the button explains itself. */
export function runBlocker(feature: ActivityType, opts: { settings: SettingsResponse | null; browserRunning: boolean; running: boolean; now?: number }): string | null {
  const s = opts.settings;
  if (!s) return 'Loading…';
  if (opts.running) return 'Already running.';
  if (!s.profileReady) return 'Fill in About you first.';
  if (!s.aiConfigured) return 'AI is not set up on this server.';
  const enabled = feature === 'feed' ? s.settings.feedEnabled : s.settings.reengageEnabled;
  if (!enabled) return 'Turn this on first.';
  const paused = s.settings.pausedUntil && new Date(s.settings.pausedUntil).getTime() > (opts.now ?? Date.now());
  if (paused) return 'Paused. Click Resume first.';
  if (!opts.browserRunning) return 'Start the LinkedIn browser first.';
  return null;
}
